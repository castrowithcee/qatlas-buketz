import { Readable } from "node:stream";
import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { createStorageKey, getStorage } from "@/lib/storage";
import { requestPreview, type PreviewAsset } from "./fetcher-client";

/** What the worker does for link previews. It acts for no account. */

export const FETCH_JOB = "link-previews.fetch";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A transaction that reaches this one preview, see the policies of app.link_preview. */
function withPreview<T>(id: string, fn: (client: PoolClient) => Promise<T>) {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('buketz.link_preview', $1, true)", [
      id,
    ]);
    return fn(client);
  });
}

type Stored = { key: string; size: number; sha256: string; type: string };

/**
 * Writes the content under a key that is listed for removal beforehand; only the preview that
 * takes it over ends that.
 */
async function store(asset: PreviewAsset): Promise<Stored> {
  const key = createStorageKey();
  await query(
    "INSERT INTO file_removal (storage_key, due_at) VALUES ($1, app.file_upload_until(now()))",
    [key],
  );
  const { size, sha256 } = await getStorage().write(
    key,
    Readable.from([asset.data]),
    asset.data.length,
  );
  return { key, size, sha256, type: asset.contentType };
}

/** Ends a load without a result. A ready preview stays as it was. */
async function giveUp(id: string, reason: string): Promise<void> {
  await withPreview(id, (client) =>
    client.query(
      `UPDATE link_preview SET pending = false,
              status = CASE WHEN status = 'ready' THEN status ELSE 'unavailable' END,
              reason = CASE WHEN status = 'ready' THEN NULL ELSE $2 END
        WHERE id = $1 AND pending`,
      [id, reason],
    ),
  );
}

async function load(id: string): Promise<void> {
  const found = await withPreview(id, (client) =>
    client.query<{ url: string; deleted: boolean }>(
      "SELECT url, app.is_workspace_deleted(workspace_id) AS deleted FROM link_preview WHERE id = $1 AND pending",
      [id],
    ),
  );
  if (!found.rows[0]) return;
  const { url, deleted } = found.rows[0];

  // Whatever forbids fetching is checked here, before the address leaves the worker.
  if (!(await getInstanceSetting("link_previews.enabled"))) {
    return giveUp(id, "disabled");
  }
  // Nothing of a deleted workspace goes out. With it back, the card offers to load it anew.
  if (deleted) return giveUp(id, "fetch-failed");
  const result = await requestPreview(url);
  if (result.kind === "retry") throw new Error("The fetcher did not answer");
  if (result.kind === "unavailable") return giveUp(id, result.reason);

  const image = result.image && (await store(result.image));
  const icon = result.icon && (await store(result.icon));
  const keys = [image, icon].flatMap((asset) => (asset ? [asset.key] : []));
  const saved = await withPreview(id, async (client) => {
    const updated = await client.query(
      `UPDATE link_preview
          SET pending = false, status = 'ready', reason = NULL, fetched_at = now(),
              title = $2, description = $3, site_name = $4,
              image_key = $5, image_size = $6, image_sha256 = $7, image_type = $8,
              icon_key = $9, icon_size = $10, icon_sha256 = $11, icon_type = $12
        WHERE id = $1 AND pending`,
      [
        id,
        result.title,
        result.description,
        result.siteName,
        ...[image, icon].flatMap((asset) => [
          asset?.key ?? null,
          asset?.size ?? null,
          asset?.sha256 ?? null,
          asset?.type ?? null,
        ]),
      ],
    );
    if (updated.rowCount !== 1) return false;
    await client.query(
      "DELETE FROM file_removal WHERE storage_key = ANY ($1)",
      [keys],
    );
    return true;
  });
  if (saved) return;
  // The preview is gone or somebody else finished it.
  for (const key of keys) {
    await getStorage().delete(key);
    await query("DELETE FROM file_removal WHERE storage_key = $1", [key]);
  }
}

/** The job FETCH_JOB. After the last attempt the preview is no longer loading. */
export async function fetchLinkPreview(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const id = (payload as { id?: unknown } | null)?.id;
  if (typeof id !== "string" || !UUID.test(id)) return;
  try {
    await load(id);
  } catch (error) {
    if (lastAttempt) await giveUp(id, "fetch-failed");
    throw error;
  }
}

/**
 * Deletes previews that nobody used for a long time, and ends loads whose job is gone, which
 * happens when a worker dies in the last attempt.
 */
export async function cleanUpLinkPreviews(): Promise<void> {
  await query(
    "DELETE FROM link_preview WHERE used_at < now() - interval '90 days'",
  );
  const orphaned = await query<{ id: string }>(
    `SELECT id FROM link_preview p
      WHERE pending AND requested_at < now() - interval '1 hour'
        AND NOT EXISTS (SELECT 1 FROM job j
                         WHERE j.type = $1 AND j.status IN ('queued', 'running')
                           AND j.payload ->> 'id' = p.id::text)`,
    [FETCH_JOB],
  );
  for (const { id } of orphaned.rows) await giveUp(id, "fetch-failed");
}
