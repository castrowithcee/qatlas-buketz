import type { PoolClient } from "pg";
import { DEPENDENT_TASK_SQL, type DependentTask } from "./dependencies";
import { SUBTREE_MAX_TASKS, type SubtreeScope } from "./rules";

/**
 * What the operations on a task with everything below it have in common. They take the lock of
 * the hierarchy, then find out what is below, and change all of it or nothing.
 */

/** What an operation did below its task. */
export type Subtree = {
  /** The tasks below that changed along. */
  affected: DependentTask[];
  /** Number of tasks below that the actor does not see. */
  hidden: number;
};

export type SubtreeRefusal =
  | {
      /** The actor lacks the permission for these tasks below. */
      status: "subtasks_forbidden";
      tasks: DependentTask[];
      /** Number of further ones that the actor does not see. */
      hidden: number;
    }
  | { status: "too_many_subtasks" };

/** The tasks at any depth below a task. Those that the actor does not see are only counted. */
export async function selectSubtree(
  client: PoolClient,
  taskId: string,
  scope: SubtreeScope = "subtree",
): Promise<
  | { status: "ok"; ids: string[]; hidden: number }
  | { status: "too_many_subtasks" }
> {
  if (scope === "task") return { status: "ok", ids: [], hidden: 0 };
  const { rows } = await client.query<{ id: string | null }>(
    "SELECT id FROM app.task_subtree($1, $2) AS id",
    [taskId, SUBTREE_MAX_TASKS + 1],
  );
  return rows.length > SUBTREE_MAX_TASKS
    ? { status: "too_many_subtasks" }
    : { status: "ok", ...splitHidden(rows) };
}

/** Of rows with null for each hidden task. */
export function splitHidden(rows: { id: string | null }[]) {
  const ids = rows.flatMap(({ id }) => id ?? []);
  return { ids, hidden: rows.length - ids.length };
}

/** What to call these tasks. Leaves out those that the actor does not see. */
export async function selectDependentTasks(
  client: PoolClient,
  ids: string[],
): Promise<DependentTask[]> {
  if (ids.length === 0) return [];
  const { rows } = await client.query<{ task: DependentTask }>(
    `SELECT ${DEPENDENT_TASK_SQL} AS task
       FROM task o JOIN task_status os ON os.id = o.status_id
      WHERE o.id = ANY ($1::uuid[]) ORDER BY o.created_at, o.id`,
    [ids],
  );
  return rows.map(({ task }) => task);
}

/**
 * Locks tasks that the actor may edit, on request also against their assignees and the accounts of their agents losing a
 * right.
 * Never waits for one while it holds another: the end of a membership and a change of the assignee
 * lock tasks and people in other orders.
 */
export async function lockTasks(
  client: PoolClient,
  ids: string[],
  withAssignees = false,
): Promise<void> {
  for (;;) {
    await client.query("SAVEPOINT task_locks");
    const locked = await client.query<{
      id: string;
      assignee: string | null;
      agentAccount: string | null;
    }>(
      `SELECT id, assignee_id AS assignee,
              app.shown_agent(agent_id, id) #>> '{account,id}' AS "agentAccount" FROM task
        WHERE id = ANY ($1::uuid[]) FOR UPDATE SKIP LOCKED`,
      [ids],
    );
    const held = new Set(locked.rows.map(({ id }) => id));
    const busyTask = ids.find((id) => !held.has(id));
    const busyAssignee =
      busyTask === undefined && withAssignees
        ? await firstBusyAssignee(client, locked.rows)
        : undefined;
    if (busyTask === undefined && busyAssignee === undefined) {
      await client.query("RELEASE SAVEPOINT task_locks");
      return;
    }
    await client.query("ROLLBACK TO SAVEPOINT task_locks");
    if (busyTask !== undefined) {
      const free = await client.query<{ id: string }>(
        "SELECT id FROM task WHERE id = $1 FOR UPDATE",
        [busyTask],
      );
      if (!free.rows[0]) throw new Error("The task to change does not exist");
    } else {
      await client.query("SELECT app.lock_assignee($1)", [busyAssignee]);
    }
    await client.query("ROLLBACK TO SAVEPOINT task_locks");
  }
}

async function firstBusyAssignee(
  client: PoolClient,
  tasks: { assignee: string | null; agentAccount: string | null }[],
): Promise<string | undefined> {
  for (const assignee of new Set(
    tasks.flatMap(({ assignee, agentAccount }) =>
      [assignee, agentAccount].filter((id) => id !== null),
    ),
  )) {
    const { rows } = await client.query<{ free: boolean }>(
      "SELECT app.try_lock_assignee($1) AS free",
      [assignee],
    );
    if (!rows[0]!.free) return assignee;
  }
  return undefined;
}

/**
 * The policies leave out rows without an error. When the actor loses a right in the middle of an
 * operation, this undoes all of it.
 */
export function expectAll(
  { rowCount }: { rowCount: number | null },
  tasks: string[],
): void {
  if (rowCount !== tasks.length) {
    throw new Error("Not every task could be changed");
  }
}
