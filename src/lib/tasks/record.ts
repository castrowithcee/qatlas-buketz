import type { PoolClient } from "pg";
import { recordChange } from "@/lib/sync";
import { recordHistory, type HistoryChange } from "./history";

/** Records a change of a task for the members of these projects. Call it last, like recordChange. */
export async function recordTask(
  client: Pick<PoolClient, "query">,
  workspaceId: string,
  projectIds: string[],
  task: { id: string; version: number },
  kind: "upsert" | "delete" = "upsert",
): Promise<void> {
  for (const projectId of projectIds) {
    await recordChange(client, {
      workspaceId,
      projectId,
      objectType: "task",
      objectId: task.id,
      kind,
      version: task.version,
    });
  }
}

/**
 * For other areas: records something that happened to a task without changing its version, in its
 * history and for the members of the projects the actor sees. Call it last, like recordChange.
 */
export async function recordTaskEvent(
  client: Pick<PoolClient, "query">,
  task: { id: string; workspaceId: string; version: number },
  changes: HistoryChange[],
): Promise<void> {
  await recordHistory(client, task, changes);
  const projects = await client.query<{ id: string }>(
    "SELECT project_id AS id FROM task_project WHERE task_id = $1 ORDER BY project_id",
    [task.id],
  );
  const projectIds = projects.rows.map(({ id }) => id);
  await recordTask(client, task.workspaceId, projectIds, task);
}
