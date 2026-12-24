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
 * Records that the tasks at the other end of their dependencies, their parents and their subtasks
 * changed, because these ones appeared or disappeared for somebody. Those of a task in projects of
 * personal areas alone hear of it only there, unless wereKnown: it just left a project of the team.
 * onlyIn: the tasks came into this project or left it, and nobody else notices. Call it last.
 */
export async function recordNeighbours(
  client: Client,
  taskIds: string[],
  { wereKnown = false, onlyIn }: { wereKnown?: boolean; onlyIn?: string } = {},
): Promise<void> {
  if (taskIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_neighbour_changes($1::uuid[], $2, $3)",
      [taskIds, wereKnown, onlyIn ?? null],
    );
  });
}

/**
 * Records a change of tasks that another one names or named as its parent or blocker. When that one
 * is only in projects of personal areas, the others learn nothing. Call it last.
 */
export async function recordNamedTasks(
  client: Client,
  namedBy: string,
  taskIds: string[],
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_named_tasks($1, $2::uuid[])", [
      namedBy,
      taskIds,
    ]);
  });
}

/** Records a change of tasks for the members of their projects in personal areas alone. Call it last. */
export async function recordPrivateChange(
  client: Client,
  taskIds: string[],
): Promise<void> {
  if (taskIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_private_task_changes($1::uuid[])", [
      taskIds,
    ]);
  });
}

/**
 * After recordRemovedTasks for a project in a personal area: who still sees the tasks keeps them.
 * shared are those that a project of the team has. Only their readers saw them in the project, so
 * nobody else hears that they left it.
 */
export async function recordKeptTasks(
  client: Client,
  projectId: string,
  taskIds: string[],
  shared: string[],
): Promise<void> {
  if (taskIds.length + shared.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query(
      "SELECT app.record_private_leave($1, $2::uuid[], $3::uuid[])",
      [projectId, taskIds, shared],
    );
  });
}

/**
 * Records that tasks from personal areas came into the team, for those who only had them there. Call it
 * before the other changes, which tell whoever sees them in the team.
 */
export async function recordTeamEntry(
  client: Client,
  taskIds: string[],
): Promise<void> {
  if (taskIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_team_entry($1::uuid[])", [taskIds]);
  });
}

/** Records something about tasks that shows in this one of their projects alone. Call it last. */
export async function recordTasksIn(
  client: Client,
  projectId: string,
  taskIds: string[],
): Promise<void> {
  if (taskIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_tasks_in($1::uuid[], $2)", [
      taskIds,
      projectId,
    ]);
  });
}

/**
 * Records a change of several tasks, also of ones the actor may not see. Leaves out deleted ones.
 * Call it last.
 */
export async function recordTasks(
  client: Client,
  taskIds: string[],
): Promise<void> {
  if (taskIds.length === 0) return;
  await runAtEnd(client, async () => {
    await client.query("SELECT app.record_task_changes($1::uuid[])", [taskIds]);
  });
}

/** Records that tasks were deleted, for the members of all their projects. Call it last. */
export async function recordDeletedTasks(
  client: Client,
  tasks: Recorded[],
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      `SELECT app.record_task_change(t.id, 'task', t.id, 'delete', t.version)
         FROM unnest($1::uuid[], $2::integer[]) AS t (id, version)`,
      [tasks.map(({ id }) => id), tasks.map(({ version }) => version)],
    );
  });
}

/** Records that tasks left a project, for its members. Call it last. */
export async function recordRemovedTasks(
  client: Client,
  workspaceId: string,
  projectId: string,
  tasks: Recorded[],
): Promise<void> {
  await runAtEnd(client, async () => {
    await client.query(
      `SELECT app.record_change($1, $2, 'task', t.id, 'delete', t.version)
         FROM unnest($3::uuid[], $4::integer[]) AS t (id, version)`,
      [
        workspaceId,
        projectId,
        tasks.map(({ id }) => id),
        tasks.map(({ version }) => version),
      ],
    );
  });
}

/** Records that a task was deleted for good, for the members of one of its projects. Call it last. */
export const recordPurgedTask = (
  client: Client,
  workspaceId: string,
  projectId: string,
  task: Recorded,
) =>
  recordChange(client, {
    workspaceId,
    projectId,
    objectType: "task",
    objectId: task.id,
    kind: "delete",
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
