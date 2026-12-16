import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import type { StatusCategory } from "@/lib/catalogs";
import { withActingAccount } from "@/lib/db";
import { recordHistory } from "./history";
import { recordTask } from "./record";

/**
 * Dependencies between tasks of a workspace: one task is blocked by another. They form a graph
 * without cycles. A dependency is an object of its own, so it does not count as a change of the
 * version of its tasks.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The other end of a dependency. */
export type DependentTask = {
  id: string;
  title: string;
  statusCategory: StatusCategory;
};
/** Number of dependencies whose other task the actor does not see. */
export type HiddenDependencies = { blockedBy: number; blocks: number };

export type TaskDependencies = {
  /** Whether a task that blocks it has a status of the category open, hidden ones included. */
  blocked: boolean;
  blockedBy: DependentTask[];
  blocks: DependentTask[];
  hiddenDependencies: HiddenDependencies;
};

const others = (own: string, other: string) =>
  `(SELECT COALESCE(json_agg(json_build_object(
                     'id', o.id, 'title', o.title, 'statusCategory', os.category)
                   ORDER BY o.created_at, o.id), '[]'::json)
      FROM task_dependency d
      JOIN task o ON o.id = d.${other}
      JOIN task_status os ON os.id = o.status_id
     WHERE d.${own} = t.id)`;

/** SQL for the dependencies of the task t. */
export const DEPENDENCY_SQL: Record<keyof TaskDependencies, string> = {
  blocked: "app.is_task_blocked(t.id)",
  blockedBy: others("task_id", "blocker_id"),
  blocks: others("blocker_id", "task_id"),
  hiddenDependencies: `json_build_object(
    'blockedBy', app.count_hidden_dependencies(t.id, true),
    'blocks', app.count_hidden_dependencies(t.id, false))`,
};

type End = {
  id: string;
  workspaceId: string;
  version: number;
  editable: boolean;
};

export type ChangeDependencyResult =
  | { status: "ok"; dependencies: TaskDependencies }
  | {
      status:
        | "not_found"
        | "forbidden"
        /** The blocking task does not exist for the actor, or does not block the task. */
        | "blocker_not_found"
        | "other_workspace"
        | "cycle";
    };

async function selectEnd(client: PoolClient, id: string): Promise<End | null> {
  if (!UUID.test(id)) return null;
  const result = await client.query<End>(
    `SELECT t.id, t.workspace_id AS "workspaceId", t.version,
            app.has_task_permission(t.id, 'project.edit') AS editable
       FROM task t WHERE t.id = $1`,
    [id],
  );
  return result.rows[0] ?? null;
}

/** Both tasks, once the actor may edit the blocked one and sees the blocking one. */
async function selectEnds(
  client: PoolClient,
  taskId: string,
  blockerId: string,
): Promise<
  | { status: "ok"; task: End; blocker: End }
  | { status: "not_found" | "forbidden" | "blocker_not_found" }
> {
  const task = await selectEnd(client, taskId);
  if (!task) return { status: "not_found" };
  if (!task.editable) return { status: "forbidden" };
  const blocker = await selectEnd(client, blockerId);
  if (!blocker) return { status: "blocker_not_found" };
  return { status: "ok", task, blocker };
}

async function selectDependencies(
  client: PoolClient,
  taskId: string,
): Promise<TaskDependencies> {
  const columns = Object.entries(DEPENDENCY_SQL)
    .map(([name, sql]) => `${sql} AS "${name}"`)
    .join(", ");
  const result = await client.query<TaskDependencies>(
    `SELECT ${columns} FROM task t WHERE t.id = $1`,
    [taskId],
  );
  return result.rows[0]!;
}

/** The tasks at the other end of every dependency, with the projects of each that the actor sees. */
export async function selectNeighbours(
  client: PoolClient,
  taskId: string,
): Promise<{ id: string; version: number; projectIds: string[] }[]> {
  const result = await client.query<{
    id: string;
    version: number;
    projectIds: string[];
  }>(
    `SELECT o.id, o.version,
            (SELECT json_agg(tp.project_id ORDER BY tp.project_id)
               FROM task_project tp WHERE tp.task_id = o.id) AS "projectIds"
       FROM task o
      WHERE o.id IN (SELECT blocker_id FROM task_dependency WHERE task_id = $1
                     UNION ALL
                     SELECT task_id FROM task_dependency WHERE blocker_id = $1)
      ORDER BY o.id`,
    [taskId],
  );
  return result.rows;
}

/** Records the change for both tasks, in the projects of each that the actor sees. */
async function recordEnds(
  client: PoolClient,
  task: End,
  blocker: End,
  added: boolean,
): Promise<void> {
  const ends = [task, blocker];
  const entry = (field: "blockedBy" | "blocks", other: End) => ({
    field,
    oldValue: added ? null : other.id,
    newValue: added ? other.id : null,
  });
  await recordHistory(client, task, [entry("blockedBy", blocker)]);
  await recordHistory(client, blocker, [entry("blocks", task)]);
  const projects = await client.query<{ taskId: string; projectId: string }>(
    `SELECT task_id AS "taskId", project_id AS "projectId" FROM task_project
      WHERE task_id = ANY ($1::uuid[]) ORDER BY project_id`,
    [ends.map(({ id }) => id)],
  );
  for (const end of ends) {
    const projectIds = projects.rows
      .filter(({ taskId }) => taskId === end.id)
      .map(({ projectId }) => projectId);
    await recordTask(client, end.workspaceId, projectIds, end);
  }
}

/**
 * Makes a task wait for another one. Needs project.edit at the blocked task and project.view at
 * the blocking one. An existing dependency stays as it is.
 */
export function addDependency(
  actor: Actor,
  taskId: string,
  blockerId: string,
): Promise<ChangeDependencyResult> {
  return withActingAccount(actor, async (client) => {
    const ends = await selectEnds(client, taskId, blockerId);
    if (ends.status !== "ok") return ends;
    const { task, blocker } = ends;
    if (task.workspaceId !== blocker.workspaceId) {
      return { status: "other_workspace" as const };
    }
    if (task.id === blocker.id) return { status: "cycle" as const };
    // Two dependencies added at the same time could close a cycle that neither of them sees.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`task_dependency:${task.workspaceId}`],
    );
    const cycle = await client.query<{ closed: boolean }>(
      "SELECT app.task_waits_for($1, $2) AS closed",
      [blocker.id, task.id],
    );
    if (cycle.rows[0]!.closed) return { status: "cycle" as const };
    const added = await client.query(
      `INSERT INTO task_dependency (task_id, blocker_id, workspace_id, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT (task_id, blocker_id) DO NOTHING`,
      [
        task.id,
        blocker.id,
        task.workspaceId,
        actor.accountId,
        actor.tokenId ?? null,
      ],
    );
    const dependencies = await selectDependencies(client, task.id);
    if (added.rowCount) await recordEnds(client, task, blocker, true);
    return { status: "ok" as const, dependencies };
  });
}

/** Ends a dependency. Needs the same permissions as adding it. */
export function removeDependency(
  actor: Actor,
  taskId: string,
  blockerId: string,
): Promise<ChangeDependencyResult> {
  return withActingAccount(actor, async (client) => {
    const ends = await selectEnds(client, taskId, blockerId);
    if (ends.status !== "ok") return ends;
    const { task, blocker } = ends;
    const removed = await client.query(
      "DELETE FROM task_dependency WHERE task_id = $1 AND blocker_id = $2",
      [task.id, blocker.id],
    );
    if (!removed.rowCount) return { status: "blocker_not_found" as const };
    const dependencies = await selectDependencies(client, task.id);
    await recordEnds(client, task, blocker, false);
    return { status: "ok" as const, dependencies };
  });
}
