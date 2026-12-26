import { query, withTransaction } from "@/lib/db";
import { setPageFileUsages, setTaskReferences } from "./store";

export const LINK_BACKFILL_JOB = "links.backfill";

export const FILE_USAGE_BACKFILL_JOB = "files.usage_backfill";

const BATCH = 200;

/**
 * Derives the references of the descriptions that were written before there were any. For the
 * worker, one transaction per task; it may be stopped and repeated at any time.
 */
export async function backfillTaskLinks(): Promise<void> {
  let after: string | null = null;
  for (;;) {
    const { rows }: { rows: { id: string }[] } = await query<{ id: string }>(
      "SELECT id FROM app.tasks_with_links($1, $2) AS id",
      [after, BATCH],
    );
    for (const { id } of rows) {
      await withTransaction(async (client) => {
        const found = await client.query<{ description: string | null }>(
          "SELECT app.lock_task_description($1) AS description",
          [id],
        );
        const { description } = found.rows[0]!;
        if (description !== null) {
          await setTaskReferences(client, id, description);
        }
      });
    }
    if (rows.length < BATCH) return;
    after = rows.at(-1)!.id;
  }
}

/** The same for the files that the content of the pages shows. */
export async function backfillPageFileUsages(): Promise<void> {
  let after: string | null = null;
  for (;;) {
    const { rows }: { rows: { id: string }[] } = await query<{ id: string }>(
      "SELECT id FROM app.pages_naming_files($1, $2) AS id",
      [after, BATCH],
    );
    for (const { id } of rows) {
      await withTransaction(async (client) => {
        const found = await client.query<{
          content: { content?: unknown[] } | null;
        }>("SELECT app.lock_page_content($1) AS content", [id]);
        const { content } = found.rows[0]!;
        if (content !== null) {
          await setPageFileUsages(client, id, content.content ?? []);
        }
      });
    }
    if (rows.length < BATCH) return;
    after = rows.at(-1)!.id;
  }
}
