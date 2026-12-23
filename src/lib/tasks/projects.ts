import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { listProjectMembers } from "@/lib/projects";
import type { DependentTask } from "./dependencies";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import { selectTask, type Task } from "./index";
import { recordNeighbours, recordRemovedTasks, recordTasks } from "./record";
import type { SubtreeScope } from "./rules";
import { lockOrder } from "./sections";
import {
  expectAll,
  lockTasks,
  selectDependentTasks,
  selectSubtree,
  type Subtree,
  type SubtreeRefusal,
} from "./subtree";

/**
 * The projects of a task. Sharing it with a further one needs project.edit there and in a project
 * it is in already, taking it out needs project.edit in that project alone. Where the project
 * leaves sharing to its managers, project.manage takes that place. The projects count as part of
 * the task, so a change raises its version.
 *
 * By default both concern everything below the task as well. Adding leaves out what is in the
 * project already, removing what is not in it: nothing changes there, so it needs no permission.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskProjects = {
  /** The projects of the task that the actor sees. */
  projects: { id: string; name: string }[];
  /** Number of its other projects. */
  hiddenProjects: number;
};

/** SQL for the projects of the task t. */
export const PROJECT_SQL: Record<keyof TaskProjects, string> = {
  projects: `(SELECT COALESCE(json_agg(json_build_object('id', ap.id, 'name', ap.name)
                                       ORDER BY lower(ap.name), ap.id), '[]'::json)
                FROM task_project atp JOIN project ap ON ap.id = atp.project_id
               WHERE atp.task_id = t.id)`,
  hiddenProjects: "app.count_hidden_projects(t.id)",
};

export type SharingRefusal =
  | {
      status:
        | "not_found"
        /** The project does not exist for the actor, or the task to take out is not in it. */
        | "project_not_found"
        | "forbidden"
        | "other_workspace"
        | "archived"
        /** A task stays in at least one project. */
        | "last_project";
    }
  /** Tasks below that are in no other project. */
  | { status: "subtasks_last_project"; tasks: DependentTask[] }
  | SubtreeRefusal;

type Ends = {
  status: "ok";
  taskId: string;
  projectId: string;
  workspaceId: string;
  assigned: boolean;
  /** Whether the task is in any other project, hidden ones included. */
  elsewhere: boolean;
  /** Whether the project is archived. */
  archived: boolean;
};

/**
 * What the operations need to know of both, or why the actor may not add the task to the project
 * or, where it is in already, take it out.
 */
async function selectEnds(
  client: PoolClient,
  taskId: string,
  projectId: string,
): Promise<Ends | SharingRefusal> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  const found = await client.query<
    Omit<Ends, "status" | "projectId" | "elsewhere" | "archived"> & {
      shareable: boolean;
    }
  >(
    `SELECT t.id AS "taskId", t.workspace_id AS "workspaceId",
            EXISTS (SELECT 1 FROM task_project tp
                     WHERE tp.task_id = t.id AND tp.project_id::text = lower($2)) AS assigned,
            app.may_share_task(t.id) AS shareable
       FROM task t WHERE t.id = $1`,
    [taskId, projectId],
  );
  const task = found.rows[0];
  if (!task) return { status: "not_found" };
  if (!UUID.test(projectId)) return { status: "project_not_found" };
  const projects = await client.query<{
    id: string;
    workspaceId: string;
    archived: boolean;
    shareable: boolean;
    elsewhere: boolean;
  }>(
    `SELECT p.id, p.workspace_id AS "workspaceId", p.archived_at IS NOT NULL AS archived,
            app.may_share_tasks_of(p.id) AS shareable,
            app.has_other_project($2, p.id) AS elsewhere
       FROM project p WHERE p.id = $1`,
    [projectId, task.taskId],
  );
  const project = projects.rows[0];
  if (!project) return { status: "project_not_found" };
  if (!project.shareable) return { status: "forbidden" };
  const { shareable, ...rest } = task;
  if (!task.assigned) {
    if (!shareable) return { status: "forbidden" };
    if (project.workspaceId !== task.workspaceId) {
      return { status: "other_workspace" };
    }
    if (project.archived) return { status: "archived" };
  }
  const { id, elsewhere, archived } = project;
  return { status: "ok", ...rest, projectId: id, elsewhere, archived };
}

/**
 * The projects the task can be added to, by the same rules as addTaskToProject: not archived ones
 * of its workspace that the actor may share with and that it is not in.
 */
export function listShareTargets(
  actor: Actor,
  taskId: string,
): Promise<TaskProjects["projects"]> {
  if (!UUID.test(taskId)) return Promise.resolve([]);
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<TaskProjects["projects"][number]>(
      `SELECT p.id, p.name
         FROM task t JOIN project p ON p.workspace_id = t.workspace_id
        WHERE t.id = $1 AND p.archived_at IS NULL
          AND app.may_share_task(t.id) AND app.may_share_tasks_of(p.id)
          AND NOT EXISTS (SELECT 1 FROM task_project tp
                           WHERE tp.task_id = t.id AND tp.project_id = p.id)
        ORDER BY lower(p.name), p.id`,
      [taskId],
    );
    return rows;
  });
}

/** The tasks below that adding or removing would change, or why it may not happen. */
async function selectAffected(
  client: PoolClient,
  { taskId, projectId }: Ends,
  removing: boolean,
  scope: SubtreeScope,
): Promise<{ status: "ok"; ids: string[]; hidden: number } | SharingRefusal> {
  const below = await selectSubtree(client, taskId, scope);
  if (below.status !== "ok") return below;
  const { rows } = await client.query<{ id: string; allowed: boolean }>(
    `SELECT t.id, CASE WHEN $3::boolean THEN app.has_other_project(t.id, $2)
                       ELSE app.may_share_task(t.id) END AS allowed
       FROM task t
      WHERE t.id = ANY ($1::uuid[])
        AND $3::boolean = EXISTS (SELECT 1 FROM task_project tp
                                   WHERE tp.task_id = t.id AND tp.project_id = $2)
      ORDER BY t.created_at, t.id`,
    [below.ids, projectId, removing],
  );
  const refused = rows.flatMap(({ id, allowed }) => (allowed ? [] : id));
  const { hidden } = below;
  // Whoever may take tasks out of the project sees all of them, so a hidden one is not in it.
  if (removing ? refused.length > 0 : refused.length + hidden > 0) {
    const tasks = await selectDependentTasks(client, refused);
    return removing
      ? { status: "subtasks_last_project", tasks }
      : { status: "subtasks_forbidden", tasks, hidden };
  }
  return { status: "ok", ids: rows.map(({ id }) => id), hidden };
}

export type NewReader = {
  id: string;
  name: string;
  roleName: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
};

/** subtasks is the number of tasks below that would change along. */
export type SharingPreview =
  | { status: "add"; newReaders: NewReader[]; subtasks: number }
  | {
      status: "remove";
      /** Whether an assignee may no longer edit one of the tasks then and it belongs to nobody. */
      releasesAssignee: boolean;
      subtasks: number;
    }
  | SharingRefusal;

/**
 * What adding the task to the project would do, or removing it. Without a named change it is
 * removing where the task is in the project already. Needs the same permissions and changes
 * nothing.
 */
export async function previewSharing(
  actor: Actor,
  taskId: string,
  projectId: string,
  input: { scope?: SubtreeScope; change?: "add" | "remove" } = {},
): Promise<SharingPreview> {
  const result = await withActingAccount(actor, async (client) => {
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    const removing = input.change ? input.change === "remove" : ends.assigned;
    if (removing) {
      if (!ends.assigned) return { status: "project_not_found" as const };
      if (!ends.elsewhere) return { status: "last_project" as const };
    }
    const below = await selectAffected(
      client,
      ends,
      removing,
      input.scope ?? "subtree",
    );
    if (below.status !== "ok") return below;
    const subtasks = below.ids.length;
    const affected =
      removing || !ends.assigned ? [ends.taskId, ...below.ids] : below.ids;
    if (removing) {
      const { rows } = await client.query<{ needed: boolean }>(
        `SELECT bool_or(app.assignee_needs_project(id, $2)) AS needed
           FROM unnest($1::uuid[]) AS id`,
        [affected, ends.projectId],
      );
      return {
        status: "remove" as const,
        releasesAssignee: rows[0]!.needed,
        subtasks,
      };
    }
    if (affected.length > 0 && ends.archived) {
      return { status: "archived" as const };
    }
    const readers = await client.query<{ id: string }>(
      `SELECT m.id FROM app.accounts_with_permission($2, 'project.view') AS m (id)
        WHERE EXISTS (SELECT 1 FROM unnest($1::uuid[]) AS t (id)
                       WHERE NOT app.reads_task_already(m.id, t.id))`,
      [affected, ends.projectId],
    );
    return {
      status: "add" as const,
      ids: readers.rows.map(({ id }) => id),
      subtasks,
    };
  });
  if (result.status !== "add") return result;
  const newReaders = await describeNewReaders(actor, projectId, result.ids);
  if (!newReaders) return { status: "project_not_found" };
  return { status: "add", subtasks: result.subtasks, newReaders };
}

/** These members of the project; null when the actor does not see it any more. */
export async function describeNewReaders(
  actor: Actor,
  projectId: string,
  ids: string[],
): Promise<NewReader[] | null> {
  const list = await listProjectMembers(actor, projectId);
  if (list.status !== "ok") return null;
  return list.members
    .filter(({ userId }) => ids.includes(userId))
    .map(({ userId, name, roleName, external }) => ({
      id: userId,
      name,
      roleName,
      external,
    }));
}

export type AddToProjectResult =
  | { status: "ok"; task: Task; subtree: Subtree }
  | SharingRefusal
  | VersionConflict;

/**
 * Adds a task to a further project of its workspace, at the end. Everybody who sees that project
 * then sees the whole task. What is in the project already stays as it is.
 */
export function addTaskToProject(
  actor: Actor,
  taskId: string,
  projectId: string,
  version: number,
  scope: SubtreeScope = "subtree",
): Promise<AddToProjectResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectEnds(client, taskId, projectId);
    if (before.status !== "ok") return before;
    await lockHierarchy(client, before.workspaceId);
    // Somebody else may have added it in the meantime.
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    const below = await selectAffected(client, ends, false, scope);
    if (below.status !== "ok") return below;
    const added = ends.assigned ? below.ids : [ends.taskId, ...below.ids];
    if (added.length > 0) {
      if (ends.archived) return { status: "archived" as const };
      await lockTasks(client, [ends.taskId, ...below.ids]);
      const conflict = await lockVersion(client, "task", ends.taskId, version);
      if (conflict) return conflict;
      expectAll(
        await client.query(
          `INSERT INTO task_project (task_id, project_id, workspace_id)
           SELECT t.id, $2, $3 FROM unnest($1::uuid[]) WITH ORDINALITY AS t (id, number)
            ORDER BY t.number`,
          [added, ends.projectId, ends.workspaceId],
        ),
        added,
      );
      expectAll(
        await client.query(
          "UPDATE task SET updated_at = clock_timestamp() WHERE id = ANY ($1::uuid[])",
          [added],
        ),
        added,
      );
      await recordHistories(
        client,
        ends.workspaceId,
        added.map((id) => ({
          taskId: id,
          field: "projects",
          oldValue: null,
          newValue: ends.projectId,
        })),
      );
    }
    const task = (await selectTask(client, ends.taskId)) as Task;
    const affected = await selectDependentTasks(client, below.ids);
    if (added.length > 0) {
      await recordTasks(client, added);
      await recordNeighbours(client, added);
    }
    return {
      status: "ok" as const,
      task,
      subtree: { affected, hidden: below.hidden },
    };
  });
}

export type RemoveFromProjectResult =
  { status: "removed"; subtree: Subtree } | SharingRefusal | VersionConflict;

/**
 * Takes a task out of a project, but never out of its last one. An assignee who could edit it only
 * there is no longer assigned.
 */
export function removeTaskFromProject(
  actor: Actor,
  taskId: string,
  projectId: string,
  version: number,
  scope: SubtreeScope = "subtree",
): Promise<RemoveFromProjectResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectEnds(client, taskId, projectId);
    if (before.status !== "ok") return before;
    if (!before.assigned) return { status: "project_not_found" as const };
    await lockHierarchy(client, before.workspaceId);
    await lockOrder(client, before.projectId);
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    if (!ends.assigned) return { status: "project_not_found" as const };
    if (!ends.elsewhere) return { status: "last_project" as const };
    const below = await selectAffected(client, ends, true, scope);
    if (below.status !== "ok") return below;
    const removed = [ends.taskId, ...below.ids];
    await lockTasks(client, removed, true);
    const conflict = await lockVersion(client, "task", ends.taskId, version);
    if (conflict) return conflict;
    const affected = await selectDependentTasks(client, below.ids);
    const { rows: released } = await client.query<{
      id: string;
      assignee: string;
    }>(
      `SELECT id, assignee_id AS assignee FROM task
        WHERE id = ANY ($1::uuid[]) AND app.assignee_needs_project(id, $2)`,
      [removed, ends.projectId],
    );
    // All of it before the assignments go, which may be what allows the actor to do it.
    await recordHistories(
      client,
      ends.workspaceId,
      removed.map((id) => ({
        taskId: id,
        field: "projects",
        oldValue: ends.projectId,
        newValue: null,
      })),
    );
    await recordHistories(
      client,
      ends.workspaceId,
      released.map(({ id, assignee }) => ({
        taskId: id,
        field: "assignee",
        oldValue: assignee,
        newValue: null,
      })),
    );
    const changed = await client.query<{ id: string; version: number }>(
      `UPDATE task SET updated_at = clock_timestamp(),
                       assignee_id = CASE WHEN id = ANY ($2::uuid[]) THEN NULL ELSE assignee_id END
        WHERE id = ANY ($1::uuid[]) RETURNING id, version`,
      [removed, released.map(({ id }) => id)],
    );
    expectAll(changed, removed);
    expectAll(
      await client.query(
        "DELETE FROM task_project WHERE task_id = ANY ($1::uuid[]) AND project_id = $2",
        [removed, ends.projectId],
      ),
      removed,
    );
    // First for the project they left: who reads a task through another one keeps it.
    await recordRemovedTasks(
      client,
      ends.workspaceId,
      ends.projectId,
      changed.rows,
    );
    await recordTasks(client, removed);
    await recordNeighbours(client, removed);
    return {
      status: "removed" as const,
      subtree: { affected, hidden: below.hidden },
    };
  });
}
