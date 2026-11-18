import { getSessionFor } from "@/lib/auth/access";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { normalizeTokenName } from "./name";
import { createApiTokenValue, hashApiToken, isApiTokenFormat } from "./token";

/**
 * API tokens of an account. Creating, listing and revoking them is account management: only a
 * signed-in human may do it, never a token, so an agent cannot widen its own access. Every
 * operation here takes the request headers and accepts a session cookie only. A Bearer header
 * is rejected even when a cookie comes along.
 */

/** Active tokens per account; a bound against runaway creation, not a security limit. */
export const MAX_ACTIVE_TOKENS = 50;
/** last_used_at is refreshed at most this often, so that a busy client does not write per call. */
const LAST_USED_GRANULARITY_SECONDS = 60;

export type ApiTokenSummary = {
  id: string;
  name: string;
  prefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
};

type Denied = "unauthenticated" | "token_not_allowed";

/** Whether the request presents a Bearer credential (RFC 6750 scheme, case-insensitive). */
export function hasBearerCredential(headers: Headers): boolean {
  return /^\s*bearer(\s|$)/i.test(headers.get("authorization") ?? "");
}

async function humanAccount(
  headers: Headers,
): Promise<{ ok: true; actor: Actor } | { ok: false; reason: Denied }> {
  if (hasBearerCredential(headers)) {
    return { ok: false, reason: "token_not_allowed" };
  }
  const session = await getSessionFor(headers);
  if (!session) return { ok: false, reason: "unauthenticated" };
  return { ok: true, actor: accountActor(session.user.id) };
}

export type CreateApiTokenResult =
  | { status: "created"; token: string; summary: ApiTokenSummary }
  | { status: Denied | "invalid_name" | "limit_reached" };

/** Creates a token for the signed-in account. The returned plain value is the only copy. */
export async function createApiToken(
  headers: Headers,
  input: { name: string },
): Promise<CreateApiTokenResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  const name = normalizeTokenName(input.name);
  if (!name) return { status: "invalid_name" };

  const value = createApiTokenValue();
  return withActingAccount(who.actor, async (client) => {
    // Serialized per account, so that two parallel creations cannot both pass the limit.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `api_token:${who.actor.accountId}`,
    ]);
    const active = await client.query<{ count: string }>(
      "SELECT count(*) FROM api_token WHERE user_id = $1 AND revoked_at IS NULL",
      [who.actor.accountId],
    );
    if (Number(active.rows[0]!.count) >= MAX_ACTIVE_TOKENS) {
      return { status: "limit_reached" as const };
    }
    const inserted = await client.query<ApiTokenSummary>(
      `INSERT INTO api_token (user_id, name, token_hash, prefix)
       VALUES ($1, $2, $3, $4)
       RETURNING id, name, prefix, created_at AS "createdAt",
                 last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"`,
      [who.actor.accountId, name, value.hash, value.displayPrefix],
    );
    return {
      status: "created" as const,
      token: value.token,
      summary: inserted.rows[0]!,
    };
  });
}

export type ListApiTokensResult =
  { status: "ok"; tokens: ApiTokenSummary[] } | { status: Denied };

/** The signed-in account's tokens, newest first, revoked ones included. */
export async function listApiTokens(
  headers: Headers,
): Promise<ListApiTokensResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  return withActingAccount(who.actor, async (client) => {
    const result = await client.query<ApiTokenSummary>(
      `SELECT id, name, prefix, created_at AS "createdAt",
              last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"
         FROM api_token
        WHERE user_id = $1
        ORDER BY created_at DESC, id`,
      [who.actor.accountId],
    );
    return { status: "ok" as const, tokens: result.rows };
  });
}

export type RevokeApiTokenResult = {
  status: "revoked" | "already_revoked" | "not_found" | Denied;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Revokes one of the signed-in account's tokens; it stops working with the next request. */
export async function revokeApiToken(
  headers: Headers,
  tokenId: string,
): Promise<RevokeApiTokenResult> {
  const who = await humanAccount(headers);
  if (!who.ok) return { status: who.reason };
  if (!UUID.test(tokenId)) return { status: "not_found" };
  return withActingAccount(who.actor, async (client) => {
    const revoked = await client.query(
      `UPDATE api_token SET revoked_at = now()
        WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`,
      [tokenId, who.actor.accountId],
    );
    if (revoked.rowCount === 1) return { status: "revoked" as const };
    const known = await client.query(
      "SELECT 1 FROM api_token WHERE id = $1 AND user_id = $2",
      [tokenId, who.actor.accountId],
    );
    return {
      status:
        known.rowCount === 1
          ? ("already_revoked" as const)
          : ("not_found" as const),
    };
  });
}

/**
 * The actor behind a presented token, or null for an unknown, malformed or revoked one. The
 * lookup goes through the hash only; the plain token is never stored, logged or put in an error.
 * Revocation takes effect with the next call because nothing is cached.
 */
export async function authenticateApiToken(
  presented: string,
): Promise<Actor | null> {
  if (!isApiTokenFormat(presented)) return null;
  const found = await query<{ user_id: string; token_id: string }>(
    "SELECT user_id, token_id FROM app.find_api_token($1)",
    [hashApiToken(presented)],
  );
  const row = found.rows[0];
  if (!row) return null;
  const actor: Actor = { accountId: row.user_id, tokenId: row.token_id };
  await touchLastUsed(actor);
  return actor;
}

async function touchLastUsed(actor: Actor): Promise<void> {
  try {
    await withActingAccount(actor, (client) =>
      client.query(
        `UPDATE api_token SET last_used_at = now()
          WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL
            AND (last_used_at IS NULL
                 OR last_used_at < now() - make_interval(secs => $3))`,
        [actor.tokenId, actor.accountId, LAST_USED_GRANULARITY_SECONDS],
      ),
    );
  } catch {
    // Bookkeeping must not fail an otherwise valid call.
  }
}
