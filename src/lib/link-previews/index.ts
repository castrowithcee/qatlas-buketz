import { createHash } from "node:crypto";
import type { Readable } from "node:stream";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { enqueue } from "@/lib/jobs";
import { consumeRateLimit } from "@/lib/rate-limit";
import { getStorage } from "@/lib/storage";
import { FETCH_JOB } from "./job";
import type { UnavailableReason } from "./protocol";
import { normalizeLinkUrl } from "./url";

/**
 * Previews of foreign pages, one per workspace and address, for members of the workspace. Only
 * requestLinkPreview ever leads to a fetch; reading never does. There is deliberately no list,
 * because addresses can hold access secrets.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** New fetches, per token and for sessions per account. */
export const LINK_PREVIEW_RATE_LIMIT = { window: 60, max: 30 };
const RELOAD_INTERVAL_SECONDS = 60;

export type LinkPreview = {
  id: string;
  status: "loading" | "ready" | "unavailable";
  reason: UnavailableReason | "fetch-failed" | "disabled" | null;
  /** A ready preview is being loaded again. */
  reloading: boolean;
  title: string | null;
  description: string | null;
  siteName: string | null;
  hasImage: boolean;
  hasIcon: boolean;
  /** ISO date in UTC, null before the first successful load. */
  fetchedOn: string | null;
};

const COLUMNS = `id,
  CASE WHEN status = 'ready' THEN 'ready' WHEN pending THEN 'loading' ELSE 'unavailable' END AS status,
  CASE WHEN NOT pending THEN reason END AS reason,
  status IS NOT DISTINCT FROM 'ready' AND pending AS reloading,
  title, description, site_name AS "siteName",
  image_key IS NOT NULL AS "hasImage", icon_key IS NOT NULL AS "hasIcon",
  to_char(fetched_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "fetchedOn"`;

const hashOf = (url: string) => createHash("sha256").update(url).digest("hex");

async function isMember(client: PoolClient, workspaceId: string) {
  const result = await client.query<{ member: boolean }>(
    "SELECT app.is_workspace_member($1) AS member",
    [workspaceId],
  );
  return result.rows[0]!.member;
}

/**
 * One stored preview. Notes the use at most once a day, but not in the read-only
 * transaction of a read token.
 */
async function select(
  client: PoolClient,
  workspaceId: string,
  by: { url: string } | { id: string },
): Promise<{ preview: LinkPreview; reloadable: boolean } | null> {
  const result = await client.query<
    LinkPreview & { reloadable: boolean; stale: boolean }
  >(
    `SELECT ${COLUMNS},
            NOT pending AND requested_at <= now() - make_interval(secs => $3) AS reloadable,
            used_at < now() - interval '1 day'
              AND current_setting('transaction_read_only') = 'off' AS stale
       FROM link_preview
      WHERE workspace_id = $1 AND ${"id" in by ? "id" : "url_hash"} = $2`,
    [workspaceId, "id" in by ? by.id : hashOf(by.url), RELOAD_INTERVAL_SECONDS],
  );
  const row = result.rows[0];
  if (!row) return null;
  const { stale, reloadable, ...preview } = row;
  if (stale) {
    await client.query(
      "UPDATE link_preview SET used_at = now() WHERE id = $1",
      [preview.id],
    );
  }
  return { preview, reloadable };
}

export type RequestResult =
  | { status: "ok"; preview: LinkPreview }
  | { status: "invalid" }
  | { status: "not_found" }
  /** The instance admin turned fetching off and there is no preview yet. */
  | { status: "disabled" }
  | { status: "limited"; retryAfter: number };

/**
 * The preview of the address, started if there is none yet. An existing one is returned as it is,
 * unless reload asks for a new load and the last one is long enough ago.
 */
export async function requestLinkPreview(
  actor: Actor,
  workspaceId: string,
  address: string,
  { reload = false } = {},
): Promise<RequestResult> {
  const url = normalizeLinkUrl(address);
  if (url === null) return { status: "invalid" };
  if (!UUID.test(workspaceId)) return { status: "not_found" };
  // Read before the transaction, so that it does not wait for a second connection.
  const enabled = await getInstanceSetting("link_previews.enabled");
  return withActingAccount(actor, async (client) => {
    if (!(await isMember(client, workspaceId))) return { status: "not_found" };
    const existing = await select(client, workspaceId, { url });
    if (existing && !(reload && existing.reloadable)) {
      return { status: "ok", preview: existing.preview };
    }

    // From here on a fetch is started; whatever forbids one is checked here.
    if (!enabled) {
      return existing
        ? { status: "ok", preview: existing.preview }
        : { status: "disabled" };
    }
    const limit = await consumeRateLimit(
      `${actor.tokenId ?? actor.accountId}|/link-previews`,
      LINK_PREVIEW_RATE_LIMIT,
      Date.now(),
      1,
      client,
    );
    if (!limit.allowed) {
      return { status: "limited", retryAfter: limit.retryAfter };
    }
    // Both statements change nothing when somebody else was faster, so only one job comes of it.
    const started = existing
      ? await client.query<{ id: string }>(
          `UPDATE link_preview SET pending = true, requested_at = now()
            WHERE id = $1 AND NOT pending
              AND requested_at <= now() - make_interval(secs => $2) RETURNING id`,
          [existing.preview.id, RELOAD_INTERVAL_SECONDS],
        )
      : await client.query<{ id: string }>(
          `INSERT INTO link_preview (workspace_id, url, url_hash, pending)
           VALUES ($1, $2, $3, true)
           ON CONFLICT (workspace_id, url_hash) DO NOTHING RETURNING id`,
          [workspaceId, url, hashOf(url)],
        );
    const id = started.rows[0]?.id;
    if (id) await enqueue(FETCH_JOB, { id }, { client });
    const { preview } = (await select(client, workspaceId, { url }))!;
    return { status: "ok", preview };
  });
}

/**
 * A stored preview; null without one or without access. By its id and not by the address, which would
 * end up in the logs of a proxy.
 */
export function getLinkPreview(
  actor: Actor,
  workspaceId: string,
  previewId: string,
): Promise<LinkPreview | null> {
  if (!UUID.test(workspaceId) || !UUID.test(previewId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const found = await select(client, workspaceId, { id: previewId });
    return found?.preview ?? null;
  });
}

export type LinkPreviewAsset = {
  contentType: string;
  /** Opens the content, which whoever calls it must read to the end or destroy. */
  open(): Promise<Readable>;
};

/** The picture or icon of a preview; null without one or without access. */
export async function openLinkPreviewAsset(
  actor: Actor,
  workspaceId: string,
  previewId: string,
  asset: "image" | "icon",
): Promise<LinkPreviewAsset | null> {
  if (!UUID.test(workspaceId) || !UUID.test(previewId)) return null;
  // Safe in the statement: one of two literals.
  const column = asset === "image" ? "image" : "icon";
  const found = await withActingAccount(actor, async (client) => {
    const result = await client.query<{ key: string; contentType: string }>(
      `SELECT ${column}_key AS key, ${column}_type AS "contentType"
         FROM link_preview
        WHERE id = $1 AND workspace_id = $2 AND ${column}_key IS NOT NULL`,
      [previewId, workspaceId],
    );
    return result.rows[0];
  });
  if (!found) return null;
  return {
    contentType: found.contentType,
    open: () => getStorage().read(found.key),
  };
}
