import type { PoolClient } from "pg";
import { runAtEnd } from "@/lib/db";
import { recordChange } from "@/lib/sync";
import { recordHistory, type HistoryChange } from "./history";

type Client = Pick<PoolClient, "query">;
type Recorded = { id: string; version: number };

/**
 * Records a change of something that belongs to the task, for the members of all its projects,
 * also of those the actor does not see. Call it last, like recordChange.
 */
export async function recordTaskPart(
  client: Client,
  taskId: string,
  objectType: string,
  object: Recorded,
  kind: "upsert" | "delete" = "upsert",
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_task_change($1, $2, $3, $4, $5)", [
      taskId,
      objectType,
      object.id,
      kind,
      object.version,
    ]);
  });
}

/** Records a change of the task itself for the members of all its projects. Call it last. */
export const recordTask = (
  client: Client,
  task: Recorded,
  kind: "upsert" | "delete" = "upsert",
) => recordTaskPart(client, task.id, "task", task, kind);

/**
 * Records that the tasks at the other end of its dependencies, its parent and its subtasks
 * changed, because this one appeared or disappeared for somebody. Call it last.
 */
export async function recordNeighbours(
  client: Client,
  taskId: string,
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_neighbour_changes($1)", [taskId]);
  });
}

/**
 * Records a change of tasks the actor may not see, from app.set_task_parent for example. Call it
 * last.
 */
export async function recordTasks(
  client: Client,
  taskIds: string[],
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_task_changes($1)", [taskIds]);
  });
}

/** Records a change of a task that concerns a single project. Call it last. */
export const recordTaskIn = (
  client: Client,
  workspaceId: string,
  projectId: string,
  task: Recorded,
  kind: "upsert" | "delete" = "upsert",
) =>
  recordChange(client, {
    workspaceId,
    projectId,
    objectType: "task",
    objectId: task.id,
    kind,
    version: task.version,
  });

/**
 * For other areas: records something that happened to a task without changing its version, in its
 * history and for the members of its projects. Call it last, like recordChange.
 */
export async function recordTaskEvent(
  client: Client,
  task: Recorded & { workspaceId: string },
  changes: HistoryChange[],
): Promise<void> {
  await recordHistory(client, task, changes);
  await recordTask(client, task);
}
