import type { PoolClient } from "pg";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One side of a relation between two tasks. */
export type End = {
  id: string;
  workspaceId: string;
  version: number;
  editable: boolean;
};

/** Null when the actor does not see the task. */
export async function selectEnd(
  client: PoolClient,
  id: string,
): Promise<End | null> {
  if (!UUID.test(id)) return null;
  const result = await client.query<End>(
    `SELECT t.id, t.workspace_id AS "workspaceId", t.version,
            app.has_task_permission(t.id, 'project.edit') AS editable
       FROM task t WHERE t.id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}
