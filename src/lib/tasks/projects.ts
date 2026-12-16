import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { listProjectMembers } from "@/lib/projects";
import { recordHistory, type HistoryChange } from "./history";
import { selectTask, type Task } from "./index";
import { recordNeighbours, recordTask, recordTaskIn } from "./record";
import { lockOrder } from "./sections";

/**
 * The projects of a task. Sharing it with a further one needs project.edit there and in a project
 * it is in already, taking it out needs project.edit in that project alone. Where the project
 * leaves sharing to its managers, project.manage takes that place. The projects count as part of
 * the task, so a change raises its version.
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

export type SharingRefusal = {
  status:
    | "not_found"
    /** The project does not exist for the actor, or the task to take out is not in it. */
    | "project_not_found"
    | "forbidden"
    | "other_workspace"
    | "archived"
    /** A task stays in at least one project. */
    | "last_project";
};

type Ends = {
  status: "ok";
  taskId: string;
  projectId: string;
  workspaceId: string;
  assigned: boolean;
  /** Whether the task is in any other project, hidden ones included. */
  elsewhere: boolean;
  assignee: string | null;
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
    Omit<Ends, "status" | "projectId" | "elsewhere"> & { shareable: boolean }
  >(
    `SELECT t.id AS "taskId", t.workspace_id AS "workspaceId", t.assignee_id AS assignee,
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
  const { id, elsewhere } = project;
  return { status: "ok", ...rest, projectId: id, elsewhere };
}

export type NewReader = {
  id: string;
  name: string;
  roleName: string;
  /** Guest of the workspace. Display only. */
  external: boolean;
};

export type SharingPreview =
  | { status: "add"; newReaders: NewReader[] }
  | {
      status: "remove";
      /** Whether the assignee may no longer edit the task then and it belongs to nobody. */
      releasesAssignee: boolean;
    }
  | SharingRefusal;

/**
 * What adding the task to the project would do, or removing it where it is in already. Needs the
 * same permissions and changes nothing.
 */
export async function previewSharing(
  actor: Actor,
  taskId: string,
  projectId: string,
): Promise<SharingPreview> {
  const result = await withActingAccount(actor, async (client) => {
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    const both = [ends.taskId, ends.projectId];
    if (ends.assigned) {
      if (!ends.elsewhere) return { status: "last_project" as const };
      const { rows } = await client.query<{ needed: boolean }>(
        "SELECT app.assignee_needs_project($1, $2) AS needed",
        both,
      );
      return {
        status: "remove" as const,
        releasesAssignee: rows[0]!.needed,
      };
    }
    const readers = await client.query<{ id: string }>(
      `SELECT m.user_id AS id FROM project_member m
         JOIN role_permission p ON p.role_id = m.role_id AND p.permission = 'project.view'
        WHERE m.project_id = $2 AND NOT app.reads_task_already(m.user_id, $1)`,
      both,
    );
    return { status: "add" as const, ids: readers.rows.map(({ id }) => id) };
  });
  if (result.status !== "add") return result;
  const list = await listProjectMembers(actor, projectId);
  if (list.status !== "ok") return { status: "project_not_found" };
  return {
    status: "add",
    newReaders: list.members
      .filter(({ userId }) => result.ids.includes(userId))
      .map(({ userId, name, roleName, external }) => ({
        id: userId,
        name,
        roleName,
        external,
      })),
  };
}

export type AddToProjectResult =
  { status: "ok"; task: Task } | SharingRefusal | VersionConflict;

/**
 * Adds a task to a further project of its workspace, at the end. Everybody who sees that project
 * then sees the whole task. A task that is in the project already stays as it is.
 */
export function addTaskToProject(
  actor: Actor,
  taskId: string,
  projectId: string,
  version: number,
): Promise<AddToProjectResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectEnds(client, taskId, projectId);
    if (before.status !== "ok") return before;
    const conflict = await lockVersion(client, "task", taskId, version);
    // Somebody else may have added it in the meantime.
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    if (ends.assigned) {
      return {
        status: "ok" as const,
        task: (await selectTask(client, taskId)) as Task,
      };
    }
    if (conflict) return conflict;
    await client.query(
      "INSERT INTO task_project (task_id, project_id, workspace_id) VALUES ($1, $2, $3)",
      [ends.taskId, ends.projectId, ends.workspaceId],
    );
    await client.query(
      "UPDATE task SET updated_at = clock_timestamp() WHERE id = $1",
      [ends.taskId],
    );
    await recordHistory(
      client,
      { id: ends.taskId, workspaceId: ends.workspaceId },
      [{ field: "projects", oldValue: null, newValue: ends.projectId }],
    );
    const task = (await selectTask(client, taskId)) as Task;
    await recordTask(client, task);
    await recordNeighbours(client, task.id);
    return { status: "ok" as const, task };
  });
}

export type RemoveFromProjectResult =
  { status: "removed" } | SharingRefusal | VersionConflict;

/**
 * Takes a task out of a project, but never out of its last one. An assignee who could edit it only
 * there is no longer assigned.
 */
export function removeTaskFromProject(
  actor: Actor,
  taskId: string,
  projectId: string,
  version: number,
): Promise<RemoveFromProjectResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectEnds(client, taskId, projectId);
    if (before.status !== "ok") return before;
    if (!before.assigned) return { status: "project_not_found" as const };
    await lockOrder(client, before.projectId);
    // Before the task, as a membership that ends does it.
    if (before.assignee) {
      await client.query("SELECT app.lock_assignee($1)", [before.assignee]);
    }
    const conflict = await lockVersion(client, "task", taskId, version);
    if (conflict) return conflict;
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    if (!ends.assigned) return { status: "project_not_found" as const };
    if (!ends.elsewhere) return { status: "last_project" as const };
    if (ends.assignee !== before.assignee) {
      // Assigned anew while this call waited, so the lock is that of somebody else.
      return { status: "version_conflict" as const, currentVersion: version };
    }
    const task = { id: ends.taskId, workspaceId: ends.workspaceId };
    const { rows } = await client.query<{ needed: boolean }>(
      "SELECT app.assignee_needs_project($1, $2) AS needed",
      [ends.taskId, ends.projectId],
    );
    const released = rows[0]!.needed;
    // All of it before the assignment goes, which may be what allows the actor to do it.
    const changes: HistoryChange[] = [
      { field: "projects", oldValue: ends.projectId, newValue: null },
    ];
    if (released) {
      changes.push({
        field: "assignee",
        oldValue: ends.assignee,
        newValue: null,
      });
    }
    await recordHistory(client, task, changes);
    const changed = await client.query<{ version: number }>(
      `UPDATE task SET updated_at = clock_timestamp(),
                       assignee_id = CASE WHEN $2::boolean THEN NULL ELSE assignee_id END
        WHERE id = $1 RETURNING version`,
      [ends.taskId, released],
    );
    await client.query(
      "DELETE FROM task_project WHERE task_id = $1 AND project_id = $2",
      [ends.taskId, ends.projectId],
    );
    const recorded = { id: ends.taskId, version: changed.rows[0]!.version };
    // First for the project it left: who reads the task through another one keeps it.
    await recordTaskIn(
      client,
      ends.workspaceId,
      ends.projectId,
      recorded,
      "delete",
    );
    await recordTask(client, recorded);
    await recordNeighbours(client, ends.taskId);
    return { status: "removed" as const };
  });
}
