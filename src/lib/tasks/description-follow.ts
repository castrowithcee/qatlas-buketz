import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { recordLinkChanges, setTaskReferences } from "@/lib/links/store";
import { followSoon } from "./description-sql";
import { saveSoon } from "./description-version";

/**
 * The job of the worker that brings app.task, and with it lists, search and links, up to the current
 * description, acting as who wrote last. A writer who may not edit the task any more leaves that for
 * the next change. Then it tells the changes of the workspace about the task; the entry carries no
 * text and is made anyway. Both steps may be repeated.
 */
export async function followTaskDescription(payload: unknown): Promise<void> {
  const { taskId, accountId, tokenId } = payload as {
    taskId: string;
    accountId: string;
    tokenId: string | null;
  };
  const actor: Actor = { accountId, tokenId: tokenId ?? undefined };
  await withActingAccount(actor, async (client) => {
    // Without the lock first: a revoked token makes the transaction read only, which refuses to lock
    // even nothing.
    const { rows } = await client.query<{ editable: boolean }>(
      "SELECT app.has_task_permission($1, 'project.edit') AS editable",
      [taskId],
    );
    if (!rows[0]!.editable) return;
    // Before the row in the search, which whoever changes the task takes after this one. The next
    // statement sees what a change before this one has brought.
    await client.query("SELECT 1 FROM task WHERE id = $1 FOR NO KEY UPDATE", [
      taskId,
    ]);
    const followed = await client.query<{ description: string }>(
      `UPDATE task t SET description = h.text, description_revision = h.revision
         FROM task_description_head h
        WHERE t.id = $1 AND h.task_id = t.id AND h.revision > t.description_revision
        RETURNING t.description`,
      [taskId],
    );
    const text = followed.rows[0]?.description;
    if (text === undefined) return;
    await recordLinkChanges(
      client,
      await setTaskReferences(client, taskId, text),
      taskId,
    );
  });
  // In a transaction of its own without an account, and nothing for a task that is gone.
  await query("SELECT app.record_description_change($1)", [taskId]);
}

/** The jobs pass over a task in the trash, so they are due again for those that came back. */
export async function resumeDescriptions(
  client: PoolClient,
  actor: Actor,
  taskIds: string[],
): Promise<void> {
  const { rows } = await client.query<{
    id: string;
    behind: boolean;
    unsaved: boolean;
  }>(
    `SELECT t.id, h.revision > t.description_revision AS behind,
            h.revision > h.covered_revision AS unsaved
       FROM task t JOIN task_description_head h ON h.task_id = t.id
      WHERE t.id = ANY ($1::uuid[]) ORDER BY t.id`,
    [taskIds],
  );
  for (const { id, behind, unsaved } of rows) {
    if (behind) await followSoon(client, actor, id);
    if (unsaved) await saveSoon(client, id);
  }
}
