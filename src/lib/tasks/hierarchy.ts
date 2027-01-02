import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { DEPENDENT_TASK_SQL, type DependentTask } from "./dependencies";
import { selectEnd, type End } from "./end";
import {
  insertTask,
  selectTask,
  type IncompleteTask,
  type InvalidTask,
  type Task,
  type TaskChange,
} from "./index";
import { recordNamedTasks, recordTask } from "./record";
import { shortIdSql } from "./short-id";

/**
 * Tasks below other tasks. The hierarchy says nothing about projects: a subtask may be in others
 * than its parent. The parent counts as part of the subtask, so a move raises the version of the
 * subtask, and that of no other task.
 */

export type TaskHierarchy = {
  parent: DependentTask | null;
  /** Whether the task has a parent that the actor does not see. */
  hiddenParent: boolean;
  /** Directly below the task, as far as the actor sees them. */
  subtasks: DependentTask[];
  /** Number of further ones. */
  hiddenSubtasks: number;
  /** Number of those directly below with a status of the category open, hidden ones included. */
  openSubtasks: number;
};

/** SQL for the hierarchy around the task t. The policy of task_parent leaves out hidden tasks. */
export const HIERARCHY_SQL: Record<keyof TaskHierarchy, string> = {
  parent: `(SELECT ${DEPENDENT_TASK_SQL}
              FROM task_parent h
              JOIN task o ON o.id = h.parent_id
              JOIN task_status os ON os.id = o.status_id
             WHERE h.task_id = t.id)`,
  hiddenParent: `(app.has_task_parent(t.id)
                  AND NOT EXISTS (SELECT 1 FROM task_parent h WHERE h.task_id = t.id))`,
  subtasks: `(SELECT COALESCE(json_agg(${DEPENDENT_TASK_SQL}
                                       ORDER BY o.created_at, o.id), '[]'::json)
                FROM task_parent h
                JOIN task o ON o.id = h.task_id
                JOIN task_status os ON os.id = o.status_id
               WHERE h.parent_id = t.id)`,
  hiddenSubtasks: "app.count_hidden_subtasks(t.id)",
  openSubtasks: "app.count_open_subtasks(t.id)",
};

export type SubtaskNode = DependentTask & {
  parentId: string;
  version: number;
  status: string;
  canEdit: boolean;
  /** A project of the task that the actor sees, the given one if the task is in it. */
  projectId: string | null;
  hiddenSubtasks: number;
  openSubtasks: number;
};

/**
 * Every task the actor sees below one of the given ones, on any level, read at once. A task below a
 * hidden one is not reached.
 */
export function listSubtasksBelow(
  actor: Actor,
  projectId: string,
  taskIds: string[],
): Promise<SubtaskNode[]> {
  if (taskIds.length === 0) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    // shortcut: whole trees at once, load per level when projects get trees of thousands.
    const result = await client.query<SubtaskNode>(
      `WITH RECURSIVE below (id) AS (
         SELECT task_id FROM task_parent WHERE parent_id = ANY ($2::uuid[])
         UNION
         SELECT h.task_id FROM below b JOIN task_parent h ON h.parent_id = b.id
       )
       SELECT o.id, ${shortIdSql("o.id")} AS "shortId", o.title, os.category AS "statusCategory", h.parent_id AS "parentId",
              o.version, o.status_id AS status, app.has_task_permission(o.id, 'project.edit') AS "canEdit",
              app.count_hidden_subtasks(o.id) AS "hiddenSubtasks",
              app.count_open_subtasks(o.id) AS "openSubtasks",
              (SELECT tp.project_id FROM task_project tp
                WHERE tp.task_id = o.id
                  AND app.has_project_permission(tp.project_id, 'project.view')
                ORDER BY (tp.project_id = $1) DESC, tp.project_id
                LIMIT 1) AS "projectId"
         FROM below b
         JOIN task_parent h ON h.task_id = b.id
         JOIN task o ON o.id = b.id
         JOIN task_status os ON os.id = o.status_id
        ORDER BY o.created_at, o.id`,
      [projectId, taskIds],
    );
    return result.rows;
  });
}

/** Call it before any lock on a task. It holds until commit. */
export const lockHierarchy = (client: PoolClient, workspaceId: string) =>
  client.query("SELECT app.lock_task_hierarchy($1)", [workspaceId]);

/** The task that is to get a subtask, locked against being deleted or leaving a project. */
async function lockParent(client: PoolClient, id: string): Promise<End | null> {
  const found = await selectEnd(client, id);
  if (!found?.editable) return found;
  await client.query("SELECT id FROM task WHERE id = $1 FOR KEY SHARE", [id]);
  // It may have changed until the lock was free.
  return selectEnd(client, id);
}

export type CreateSubtaskResult =
  | { status: "created"; task: Task }
  | { status: "not_found" | "forbidden" }
  | InvalidTask
  | IncompleteTask;

/**
 * Creates a task below another one, in those of its projects in which the actor may edit.
 * Otherwise like createTask.
 */
export function createSubtask(
  actor: Actor,
  parentId: string,
  input: TaskChange & { title: string },
): Promise<CreateSubtaskResult> {
  return withActingAccount(actor, async (client) => {
    const found = await selectEnd(client, parentId);
    if (!found) return { status: "not_found" as const };
    if (!found.editable) return { status: "forbidden" as const };
    await lockHierarchy(client, found.workspaceId);
    const parent = await lockParent(client, found.id);
    if (!parent) return { status: "not_found" as const };
    const projects = await client.query<{ id: string }>(
      `SELECT project_id AS id FROM task_project
        WHERE task_id = $1 AND app.has_project_permission(project_id, 'project.edit')
        ORDER BY project_id`,
      [parent.id],
    );
    if (projects.rows.length === 0) return { status: "forbidden" as const };
    return insertTask(
      client,
      actor,
      {
        workspaceId: parent.workspaceId,
        projectIds: projects.rows.map(({ id }) => id),
        parentId: parent.id,
      },
      input,
    );
  });
}

export type SetParentResult =
  | { status: "changed"; task: Task }
  | {
      status:
        | "not_found"
        | "forbidden"
        /** The new parent does not exist for the actor. */
        | "parent_not_found"
        | "parent_forbidden"
        | "other_workspace"
        | "cycle";
    }
  | VersionConflict;

/**
 * Puts a task with everything below it under another one, or under none with null. Needs
 * project.edit at the task and at the new parent, not at the former one. No task changes its
 * projects. Without an actual change the version stays.
 */
export function setTaskParent(
  actor: Actor,
  taskId: string,
  parentId: string | null,
  version: number,
): Promise<SetParentResult> {
  return withActingAccount(actor, async (client) => {
    const task = await selectEnd(client, taskId);
    if (!task) return { status: "not_found" as const };
    if (!task.editable) return { status: "forbidden" as const };
    await lockHierarchy(client, task.workspaceId);
    const conflict = await lockVersion(client, "task", task.id, version);
    if (conflict) return conflict;
    if (parentId !== null) {
      const parent = await lockParent(client, parentId);
      if (!parent) return { status: "parent_not_found" as const };
      if (!parent.editable) return { status: "parent_forbidden" as const };
      if (parent.workspaceId !== task.workspaceId) {
        return { status: "other_workspace" as const };
      }
      const cycle = await client.query<{ closed: boolean }>(
        "SELECT app.task_is_within($1, $2) AS closed",
        [parent.id, task.id],
      );
      if (cycle.rows[0]!.closed) return { status: "cycle" as const };
    }
    // The former parent may be hidden from the actor, so its id stays in here.
    const moved = await client.query<{ parents: string[] }>(
      "SELECT app.set_task_parent($1, $2) AS parents",
      [task.id, parentId],
    );
    const { parents } = moved.rows[0]!;
    if (parents.length > 0) {
      await client.query(
        "UPDATE task SET updated_at = clock_timestamp() WHERE id = $1",
        [task.id],
      );
    }
    const changed = (await selectTask(client, task.id)) as Task;
    if (parents.length > 0) {
      await recordTask(client, changed);
      await recordNamedTasks(client, task.id, parents);
    }
    return { status: "changed" as const, task: changed };
  });
}
