import { query, withTransaction } from "@/lib/db";
import { setTaskReferences } from "./store";

export const LINK_BACKFILL_JOB = "links.backfill";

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
