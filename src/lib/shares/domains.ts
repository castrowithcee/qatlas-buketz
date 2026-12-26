import { randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { withActingAccount } from "@/lib/db";
import { readHtmlPreviewUrl } from "@/lib/files/html-preview-url";
import { consumeRateLimit } from "@/lib/rate-limit";
import { isInstanceDomain, normalizeDomainName } from "./domain-name";
import { lookupProof, PROOF_LABEL, type ProofResult } from "./domain-proof";
import { selectManagedTarget } from "./publish";
import type { ManageRefusal } from "./shared";

/**
 * The domain of a public teamspace. Everything here needs project.manage in the teamspace and a
 * person, never a token. Whether the DNS record is there is noted by the database alone, see
 * app.note_public_domain; the worker looks for it over and over, see domain-job.ts.
 */

/** How often the record of one domain can be asked for by hand. */
export const DOMAIN_CHECK_LIMIT = { window: 60, max: 5 };

export type PublicDomain = {
  hostname: string;
  /** The TXT record to set: its name and value. The value is a secret of those who manage. */
  record: { name: string; value: string };
  /**
   * pending: never confirmed. verified: served. lost: the record is missing, served until
   * servedUntil. ended: it was missing too long.
   */
  state: "pending" | "verified" | "lost" | "ended";
  /** ISO 8601, as all times here. */
  verifiedAt: string | null;
  lostAt: string | null;
  servedUntil: string | null;
  checkedAt: string | null;
};

type Row = {
  id: string;
  shareId: string;
  hostname: string;
  proof: string;
  verifiedAt: string | null;
  lostAt: string | null;
  servedUntil: string | null;
  over: boolean;
  checkedAt: string | null;
};
type Found =
  { status: "ok"; shareId: string | null; workspaceId: string } | ManageRefusal;

async function find(
  client: PoolClient,
  actor: Actor,
  teamspaceId: string,
): Promise<Found> {
  const target = await selectManagedTarget(client, actor, {
    kind: "teamspace",
    id: teamspaceId,
  });
  if (target.status !== "ok") return target;
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM public_share WHERE teamspace_id = $1",
    [teamspaceId],
  );
  return {
    status: "ok",
    shareId: rows[0]?.id ?? null,
    workspaceId: target.workspaceId,
  };
}

async function selectRow(
  client: PoolClient,
  shareId: string,
): Promise<Row | null> {
  const { rows } = await client.query<Row>(
    `SELECT id, share_id AS "shareId", hostname, proof,
            to_json(verified_at) #>> '{}' AS "verifiedAt", to_json(lost_at) #>> '{}' AS "lostAt",
            to_json(lost_at + interval '7 days') #>> '{}' AS "servedUntil",
            COALESCE(lost_at <= now() - interval '7 days', false) AS over,
            to_json(checked_at) #>> '{}' AS "checkedAt"
       FROM public_domain WHERE share_id = $1`,
    [shareId],
  );
  return rows[0] ?? null;
}

const iso = (at: string | null) => at && new Date(at).toISOString();

function toDomain(row: Row | null): PublicDomain | null {
  if (!row) return null;
  const { verifiedAt, lostAt, over } = row;
  const state = lostAt
    ? verifiedAt && !over
      ? "lost"
      : "ended"
    : verifiedAt
      ? "verified"
      : "pending";
  return {
    hostname: row.hostname,
    record: { name: `${PROOF_LABEL}.${row.hostname}`, value: row.proof },
    state,
    verifiedAt: state === "ended" ? null : iso(verifiedAt),
    lostAt: iso(lostAt),
    servedUntil: state === "lost" ? iso(row.servedUntil) : null,
    checkedAt: iso(row.checkedAt),
  };
}

export type GetPublicDomainResult =
  | {
      status: "ok";
      /** Whether the teamspace has a public link, which a domain needs. */
      published: boolean;
      domain: PublicDomain | null;
    }
  | ManageRefusal;

export function getPublicDomain(
  actor: Actor,
  teamspaceId: string,
): Promise<GetPublicDomainResult> {
  return withActingAccount<GetPublicDomainResult>(actor, async (client) => {
    const found = await find(client, actor, teamspaceId);
    if (found.status !== "ok") return found;
    const { shareId } = found;
    return {
      status: "ok",
      published: shareId !== null,
      domain: toDomain(shareId ? await selectRow(client, shareId) : null),
    };
  });
}

export type SetPublicDomainResult =
  | { status: "set"; domain: PublicDomain }
  /** taken: another share holds it confirmed. */
  | { status: "invalid" | "instance_domain" | "taken" | "not_public" }
  | ManageRefusal;

/** Another name gets another proof and has to be confirmed anew; the same one changes nothing. */
export function setPublicDomain(
  actor: Actor,
  teamspaceId: string,
  input: string,
): Promise<SetPublicDomainResult> {
  return withActingAccount<SetPublicDomainResult>(actor, async (client) => {
    const found = await find(client, actor, teamspaceId);
    if (found.status !== "ok") return found;
    const hostname = normalizeDomainName(input);
    if (!hostname) return { status: "invalid" };
    if (
      isInstanceDomain(hostname, readAuthEnv().publicUrl, readHtmlPreviewUrl())
    ) {
      return { status: "instance_domain" };
    }
    const { shareId, workspaceId } = found;
    if (!shareId) return { status: "not_public" };
    const { rows } = await client.query<{ taken: boolean }>(
      "SELECT app.is_public_domain_taken($1, $2) AS taken",
      [hostname, shareId],
    );
    if (rows[0]!.taken) return { status: "taken" };
    const before = await selectRow(client, shareId);
    if (before?.hostname !== hostname) {
      await client.query("DELETE FROM public_domain WHERE share_id = $1", [
        shareId,
      ]);
      await client.query(
        `INSERT INTO public_domain (id, workspace_id, share_id, hostname, proof)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (share_id) DO NOTHING`,
        [
          randomUUID(),
          workspaceId,
          shareId,
          hostname,
          randomBytes(24).toString("base64url"),
        ],
      );
    }
    return {
      status: "set",
      domain: toDomain(await selectRow(client, shareId))!,
    };
  });
}

export type RemovePublicDomainResult = { status: "removed" } | ManageRefusal;

/** Served no longer, at once. */
export function removePublicDomain(
  actor: Actor,
  teamspaceId: string,
): Promise<RemovePublicDomainResult> {
  return withActingAccount<RemovePublicDomainResult>(actor, async (client) => {
    const found = await find(client, actor, teamspaceId);
    if (found.status !== "ok") return found;
    await client.query("DELETE FROM public_domain WHERE share_id = $1", [
      found.shareId,
    ]);
    return { status: "removed" };
  });
}

export type CheckPublicDomainResult =
  | {
      status: "ok";
      /** found with a domain that stays pending: another share holds it. */
      lookup: ProofResult;
      domain: PublicDomain | null;
    }
  | { status: "limited"; retryAfter: number }
  | ManageRefusal;

/** Looks for the record now. */
export async function checkPublicDomain(
  actor: Actor,
  teamspaceId: string,
  look: typeof lookupProof = lookupProof,
): Promise<CheckPublicDomainResult> {
  const before = await withActingAccount<
    | { status: "ok"; row: Row }
    | Exclude<CheckPublicDomainResult, { status: "ok" }>
  >(actor, async (client) => {
    const found = await find(client, actor, teamspaceId);
    if (found.status !== "ok") return found;
    const row = found.shareId ? await selectRow(client, found.shareId) : null;
    if (!row) return { status: "not_found" };
    const limit = await consumeRateLimit(
      `${row.shareId}|/public-domain-check`,
      DOMAIN_CHECK_LIMIT,
      Date.now(),
      1,
      client,
    );
    return limit.allowed
      ? { status: "ok", row }
      : { status: "limited", retryAfter: limit.retryAfter };
  });
  if (before.status !== "ok") return before;
  const { id, shareId, hostname, proof } = before.row;
  // Outside of any transaction: it takes as long as the name server likes.
  const lookup = await look(hostname, proof);
  return withActingAccount<CheckPublicDomainResult>(actor, async (client) => {
    const found = await find(client, actor, teamspaceId);
    if (found.status !== "ok") return found;
    // Removed or replaced meanwhile.
    const now = await selectRow(client, shareId);
    if (now?.id === id && lookup !== "unknown") {
      await client.query("SELECT app.note_public_domain($1, $2, $3, $4)", [
        id,
        hostname,
        proof,
        lookup === "found",
      ]);
    }
    return {
      status: "ok",
      lookup,
      domain: toDomain(await selectRow(client, shareId)),
    };
  });
}
