import type { PoolClient } from "pg";
import { query, withTransaction } from "@/lib/db";
import {
  recordLinkChanges,
  setPageBaseUsages,
  setPageFileUsages,
  setPageReferences,
} from "@/lib/links";
import { openPage } from "./collab";
import { selectRevision } from "./content-sql";
import { saveVersion, type PageState } from "./version-save";

/**
 * What the worker does with the content of pages after it was written. It acts for the page and not
 * for who wrote last: that right may have ended by then.
 */

/** Without an account, which sees nothing but this page. See app.followed_page. */
const following = <T>(
  pageId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> =>
  withTransaction(async (client) => {
    await client.query("SELECT set_config('buketz.followed_page', $1, true)", [
      pageId,
    ]);
    return fn(client);
  });

/** The current content as JSON, null for a page that is gone or in the trash. */
async function openFollowed(pageId: string): Promise<PageState | null> {
  const stored = await following(pageId, (client) =>
    selectRevision(client, pageId),
  );
  if (!stored) return null;
  const opened = stored.source && (await openPage(stored.source));
  if (!opened?.ok) throw new Error("The stored page cannot be read");
  return {
    revision: stored.current,
    json: Buffer.from(opened.page).toString(),
  };
}

/** Locks the page and its page_content, in this order. */
const lockFollowed = (client: PoolClient, pageId: string) =>
  client.query("SELECT app.lock_page_content($1) IS NULL", [pageId]);

const pageOf = (payload: unknown) => (payload as { pageId: string }).pageId;

const DELETE_BATCH = 1_000;

/**
 * Brings page_content up to the current revision, and then tells the changes of the workspace about
 * the page and whoever watches it. All steps may be repeated. Throws a ConversionError when there is
 * no time for the conversion.
 */
export async function followPageContent(payload: unknown): Promise<void> {
  const pageId = pageOf(payload);
  const state = await openFollowed(pageId);
  if (state) {
    await following(pageId, async (client) => {
      // Before the row in the search, which whoever changes the page takes after this one.
      await lockFollowed(client, pageId);
      // Another worker may have been faster with a newer revision.
      const stands = await client.query(
        `INSERT INTO page_content (page_id, workspace_id, revision, content)
         SELECT id, workspace_id, $2::integer, $3::jsonb FROM page WHERE id = $1
         ON CONFLICT (page_id) DO UPDATE
           SET revision = excluded.revision, content = excluded.content
         WHERE page_content.revision <= excluded.revision`,
        [pageId, state.revision, state.json],
      );
      // References and file usages follow the content that stands.
      if (stands.rowCount) {
        const { content = [] } = JSON.parse(state.json) as {
          content?: unknown[];
        };
        await setPageBaseUsages(client, pageId, content);
        await setPageFileUsages(client, pageId, content);
        await recordLinkChanges(
          client,
          await setPageReferences(client, pageId, content),
          pageId,
        );
      }
    });
  }
  // Each in a transaction of its own without an account, and nothing for a page that is gone.
  await query("SELECT app.record_page_change($1)", [pageId]);
  await query("SELECT app.notify_page_content($1)", [pageId]);
}

/**
 * Saves a version of a page that rests or has been changed for a while. It names everybody who
 * changed something. Throws a ConversionError when there is no time for the conversion.
 */
export async function saveRestingPage(payload: unknown): Promise<void> {
  const pageId = pageOf(payload);
  const state = await openFollowed(pageId);
  if (!state) return;
  await following(pageId, async (client) => {
    await lockFollowed(client, pageId);
    const { rowCount } = await client.query(
      "SELECT 1 FROM page WHERE id = $1",
      [pageId],
    );
    if (rowCount) await saveVersion(client, pageId, state, "automatic");
  });
}

/** Removes the parts of the logs that no base needs and a version covers. */
export async function deleteCoveredPageHistory(): Promise<void> {
  let deleted: number;
  do {
    const { rows } = await query<{ deleted: number }>(
      "SELECT app.delete_covered_page_history($1) AS deleted",
      [DELETE_BATCH],
    );
    deleted = rows[0]!.deleted;
  } while (deleted > 0);
}
