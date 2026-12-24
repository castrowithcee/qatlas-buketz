import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import {
  recordLinkChanges,
  setPageFileUsages,
  setPageReferences,
} from "@/lib/links";
import { openPage } from "./collab";
import { selectRevision } from "./content-sql";
import { checkEditable } from "./content-write";
import { readPageState, savePageState } from "./versions";

/** What the worker does with the content of pages after it was written. */

function parseJob(payload: unknown): { pageId: string; actor: Actor } {
  const { pageId, accountId, tokenId } = payload as {
    pageId: string;
    accountId: string;
    tokenId: string | null;
  };
  return { pageId, actor: { accountId, tokenId: tokenId ?? undefined } };
}

const DELETE_BATCH = 1_000;

/**
 * Brings page_content up to the current revision, acting as who wrote last, and then tells the
 * changes of the workspace about the page and whoever watches it. A writer who may not edit it any
 * more leaves the content for the next change; the entry carries none and is made anyway. All steps
 * may be repeated. Throws a ConversionError when there is no time for the conversion.
 */
export async function followPageContent(payload: unknown): Promise<void> {
  const { pageId, actor } = parseJob(payload);
  const stored = await withActingAccount(actor, async (client) =>
    (await checkEditable(client, pageId)).status === "ok"
      ? selectRevision(client, pageId)
      : null,
  );
  if (stored) {
    const opened = stored.source && (await openPage(stored.source));
    if (!opened?.ok) throw new Error("The stored page cannot be read");
    await withActingAccount(actor, async (client) => {
      // Before the row in the search, which whoever changes the page takes after this one.
      await client.query("SELECT 1 FROM page WHERE id = $1 FOR KEY SHARE", [
        pageId,
      ]);
      const access = await checkEditable(client, pageId);
      if (access.status !== "ok") return;
      // Another worker may have been faster with a newer revision.
      const stands = await client.query(
        `INSERT INTO page_content (page_id, workspace_id, revision, content)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (page_id) DO UPDATE
           SET revision = excluded.revision, content = excluded.content
         WHERE page_content.revision <= excluded.revision`,
        [
          pageId,
          access.workspaceId,
          stored.current,
          Buffer.from(opened.page).toString(),
        ],
      );
      // References and file usages follow the content that stands.
      if (stands.rowCount) {
        const { content } = JSON.parse(Buffer.from(opened.page).toString()) as {
          content?: unknown[];
        };
        await setPageFileUsages(client, pageId, content ?? []);
        await recordLinkChanges(
          client,
          await setPageReferences(client, pageId, content ?? []),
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
 * Saves a version of a page that rests or has been changed for a while, acting as who wrote last. A
 * writer who may not edit it any more leaves it for the next change. Throws a ConversionError when
 * there is no time for the conversion.
 */
export async function saveRestingPage(payload: unknown): Promise<void> {
  const { pageId, actor } = parseJob(payload);
  const read = await readPageState(actor, pageId);
  if (read.status === "ok") {
    await savePageState(actor, pageId, read.state, "automatic");
  }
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
