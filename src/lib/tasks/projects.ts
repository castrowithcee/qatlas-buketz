import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldValues,
  unmetRequirements,
  writeFieldValues,
  type InvalidFieldValue,
  type RequiredField,
} from "@/lib/fields";
import { EXTERNAL_SQL, strongestRoleSql } from "@/lib/places";
import { releaseAgents } from "./agent";
import type { DependentTask } from "./dependencies";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import { selectTask, type Task } from "./index";
import { fitTasks, holdLists } from "./lists";
import {
  recordKeptTasks,
  recordLostTasks,
  recordNeighbours,
  recordRemovedTasks,
  recordTasks,
  recordTasksIn,
  recordTeamEntry,
} from "./record";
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
 * it is in already, taking it out needs project.edit in that project and at the task. Where the project
 * leaves sharing to its managers, project.manage takes that place. The projects count as part of
 * the task, so a change raises its version.
 *
 * By default both concern everything below the task as well. Adding leaves out what is in the
 * project already, removing what is not in it: nothing changes there, so it needs no permission.
 *
 * Coming into a project of a personal area or leaving one is told in that project alone. It does not
 * raise the version, because the team would see that something happened. As long as a project of the
 * team has the task, the one in the personal area gives no right to it and only shows it to those who
 * reach it through the team (task_project.grants).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TaskProjects = {
  /** The projects of the task that the actor sees, first those that give rights to it. */
  projects: { id: string; name: string }[];
  /** Number of its other projects. */
  hiddenProjects: number;
};

/** SQL for the projects of the task t. */
export const PROJECT_SQL: Record<keyof TaskProjects, string> = {
  projects: `(SELECT COALESCE(json_agg(json_build_object('id', ap.id, 'name', ap.name)
                                       ORDER BY NOT atp.grants, lower(ap.name), ap.id), '[]'::json)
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
  /** Whether the project lies in a personal area. */
  personal: boolean;
  /** Whether the actor may edit the task. Only taking it out of such a project does without. */
  editable: boolean;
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
    Omit<
      Ends,
      "status" | "projectId" | "elsewhere" | "archived" | "personal"
    > & {
      shareable: boolean;
    }
  >(
    `SELECT t.id AS "taskId", t.workspace_id AS "workspaceId",
            app.has_task_permission(t.id, 'project.edit') AS editable,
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
    personal: boolean;
  }>(
    `SELECT p.id, p.workspace_id AS "workspaceId", p.archived_at IS NOT NULL AS archived,
            app.may_share_tasks_of(p.id) AS shareable,
            app.has_other_project($2, p.id) AS elsewhere, pl.area_id IS NOT NULL AS personal
       FROM project p JOIN place pl ON pl.id = p.id WHERE p.id = $1`,
    [projectId, task.taskId],
  );
  const project = projects.rows[0];
  if (!project) return { status: "project_not_found" };
  const { shareable, ...rest } = task;
  if (!project.shareable) return { status: "forbidden" };
  // In a personal area the own project can hold a task that the actor only reads in the team.
  if (!task.editable && !(task.assigned && project.personal)) {
    return { status: "forbidden" };
  }
  if (!task.assigned) {
    if (!shareable) return { status: "forbidden" };
    if (project.workspaceId !== task.workspaceId) {
      return { status: "other_workspace" };
    }
    if (project.archived) return { status: "archived" };
  }
  const { id, elsewhere, archived, personal } = project;
  return {
    status: "ok",
    ...rest,
    projectId: id,
    elsewhere,
    archived,
    personal,
  };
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

/** Puts the tasks into the project, at the end. The caller counts their versions. */
async function joinProject(
  client: PoolClient,
  { workspaceId, projectId }: Ends,
  ids: string[],
): Promise<void> {
  expectAll(
    await client.query(
      `INSERT INTO task_project (task_id, project_id, workspace_id)
       SELECT t.id, $2, $3 FROM unnest($1::uuid[]) WITH ORDINALITY AS t (id, number)
        ORDER BY t.number`,
      [ids, projectId, workspaceId],
    ),
    ids,
  );
  await recordHistories(
    client,
    workspaceId,
    ids.map((id) => ({
      taskId: id,
      field: "projects",
      oldValue: null,
      newValue: projectId,
    })),
  );
}

/** Those of the tasks that only projects of personal areas have: everybody in these has a right to them. */
async function selectPrivate(
  client: PoolClient,
  ids: string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT DISTINCT tp.task_id AS id FROM task_project tp JOIN place pl ON pl.id = tp.project_id
      WHERE tp.task_id = ANY ($1::uuid[]) AND tp.grants AND pl.area_id IS NOT NULL`,
    [ids],
  );
  return rows.map(({ id }) => id);
}

type Release = { taskId: string; assignee: string };

/** The assignees who may not edit their task once it is out of the project, or as it is now with null. */
async function selectReleased(
  client: PoolClient,
  ids: string[],
  projectId: string | null,
): Promise<Release[]> {
  const { rows } = await client.query<Release>(
    `SELECT id AS "taskId", assignee_id AS assignee FROM task
      WHERE id = ANY ($1::uuid[]) AND app.assignee_needs_project(id, $2)`,
    [ids, projectId],
  );
  return rows;
}

/** Raises the version of the tasks and ends these assignments, with their history. */
async function countTasks(
  client: PoolClient,
  workspaceId: string,
  ids: string[],
  released: Release[],
): Promise<void> {
  await recordHistories(
    client,
    workspaceId,
    released.map(({ taskId, assignee }) => ({
      taskId,
      field: "assignee",
      oldValue: assignee,
      newValue: null,
    })),
  );
  expectAll(
    await client.query(
      `UPDATE task SET updated_at = clock_timestamp(),
                       assignee_id = CASE WHEN id = ANY ($2::uuid[]) THEN NULL ELSE assignee_id END
        WHERE id = ANY ($1::uuid[])`,
      [ids, released.map(({ taskId }) => taskId)],
    ),
    ids,
  );
}

/**
 * The changes after joinProject, of tasks that everybody notices or, in a personal area, nobody else.
 * entering are those that came from personal areas into the team.
 */
async function recordJoined(
  client: PoolClient,
  { projectId, personal }: Ends,
  ids: string[],
  entering: string[] = [],
): Promise<void> {
  if (!personal) {
    await recordTeamEntry(client, entering);
    await recordTasks(client, ids);
    await recordNeighbours(client, ids);
    return;
  }
  await recordTasksIn(client, projectId, ids);
  await recordNeighbours(client, ids, { onlyIn: projectId });
}

/** The changes after leaveProject, with what that told. */
async function recordLeft(
  client: PoolClient,
  { projectId, personal }: Ends,
  ids: string[],
  { counted, shared }: Pick<Left, "counted" | "shared">,
): Promise<void> {
  await recordTasks(client, counted);
  if (!personal) {
    await recordNeighbours(client, counted, { wereKnown: true });
    return;
  }
  await recordKeptTasks(
    client,
    projectId,
    ids.filter((id) => !counted.includes(id)),
    shared,
  );
  await recordNeighbours(client, ids, { onlyIn: projectId });
}

type Left = {
  released: Release[];
  /** All the tasks whose version was raised. */
  counted: string[];
  /** Those that a project of the team had while the one that they left lies in a personal area. */
  shared: string[];
};

/**
 * Takes the tasks out of the project, under the locks of lockTasks with their assignees. An
 * assignee who may no longer edit one is no longer assigned, and neither is an agent. Where other lists apply now, the
 * status and type follow them. changed are further tasks whose version counts along, joined those that just came into
 * another project, entering those of them that came from personal areas into the team.
 */
async function leaveProject(
  client: PoolClient,
  { workspaceId, projectId, personal }: Ends,
  ids: string[],
  {
    changed = [],
    joined = [],
    entering = [],
  }: { changed?: string[]; joined?: string[]; entering?: string[] } = {},
): Promise<Left> {
  const known = personal
    ? [...entering, ...(await selectPrivate(client, ids))]
    : ids;
  const released = await selectReleased(
    client,
    [...new Set([...ids, ...entering])],
    projectId,
  );
  // All of it before the assignments go, which may be what allows the actor to do it.
  await recordHistories(
    client,
    workspaceId,
    ids.map((id) => ({
      taskId: id,
      field: "projects",
      oldValue: projectId,
      newValue: null,
    })),
  );
  const freed = released.map(({ taskId }) => taskId);
  const counted = [
    ...new Set([...(personal ? [] : ids), ...freed, ...changed]),
  ];
  await countTasks(client, workspaceId, counted, released);
  const left = await client.query<{ id: string; version: number }>(
    "SELECT id, version FROM task WHERE id = ANY ($1::uuid[]) ORDER BY id",
    [ids],
  );
  expectAll(
    await client.query(
      "DELETE FROM task_project WHERE task_id = ANY ($1::uuid[]) AND project_id = $2",
      [ids, projectId],
    ),
    ids,
  );
  // Without the one that they left, and with the rights that others give now.
  const cleared = await releaseAgents(client, [
    ...new Set([...ids, ...entering]),
  ]);
  const fitted = await fitTasks(client, [...new Set([...ids, ...joined])]);
  // First for the project they left: who reads a task through another one keeps it.
  await recordRemovedTasks(
    client,
    workspaceId,
    projectId,
    left.rows.filter(({ id }) => known.includes(id)),
  );
  await recordLostTasks(client);
  return {
    released,
    counted: [...new Set([...counted, ...cleared, ...fitted])],
    shared: ids.filter((id) => !known.includes(id)),
  };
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
  | ({ status: "add"; subtasks: number } & Consequences)
  | ({ status: "remove"; subtasks: number } & Consequences)
  | SharingRefusal;

/** What a change of the projects means for others. */
type Consequences = {
  /** Who would see one of the tasks for the first time. */
  newReaders: NewReader[];
  /** Whether an assignee may no longer edit one of the tasks then and it belongs to nobody. */
  releasesAssignee: boolean;
  /**
   * Whether both the team and a personal area have the task, now or afterwards: only those with access
   * to a project of the team see and edit it then. False for whoever does not see the personal one.
   */
  personalAndTeam: boolean;
};

type Reader = { id: string; projectId: string };

/** The same with the ids alone, for tasks that leave the one project and come into the other. */
async function selectConsequences(
  client: PoolClient,
  taskIds: string[],
  sourceId: string | null,
  targetId: string | null,
): Promise<{
  readers: Reader[];
  releasesAssignee: boolean;
  personalAndTeam: boolean;
}> {
  const readers = await client.query<Reader>(
    `SELECT account_id AS id, project_id AS "projectId"
       FROM app.new_task_readers($1::uuid[], $2, $3)`,
    [taskIds, sourceId, targetId],
  );
  const { rows } = await client.query<{ releases: boolean; both: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM task x
                     WHERE x.id = ANY ($1::uuid[]) AND x.assignee_id IS NOT NULL
                       AND CASE WHEN $3::uuid IS NULL THEN app.assignee_needs_project(x.id, $2)
                                ELSE app.lacks_after_move(x.assignee_id, x.id, $2, $3, 'project.edit') END) AS releases,
            (SELECT COALESCE(bool_or(pl.area_id IS NULL) AND bool_or(pl.area_id IS NOT NULL), false)
               FROM place pl
              WHERE pl.id = $3 OR pl.id IN (
                SELECT project_id FROM task_project WHERE task_id = ANY ($1::uuid[]))) AS both`,
    [taskIds, sourceId, targetId],
  );
  return {
    readers: readers.rows,
    releasesAssignee: rows[0]!.releases,
    personalAndTeam: rows[0]!.both,
  };
}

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
    } else if (!ends.editable) return { status: "forbidden" as const };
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
    if (!removing && affected.length > 0 && ends.archived) {
      return { status: "archived" as const };
    }
    return {
      status: removing ? ("remove" as const) : ("add" as const),
      subtasks,
      ...(await selectConsequences(
        client,
        affected,
        removing ? ends.projectId : null,
        removing ? null : ends.projectId,
      )),
    };
  });
  if (!("readers" in result)) return result;
  const { readers, ...preview } = result;
  const newReaders = await describeNewReaders(actor, projectId, readers);
  return newReaders
    ? { ...preview, newReaders }
    : { status: "project_not_found" };
}

/**
 * These accounts, each with its role in the project that shows it the tasks; null when the actor does
 * not see projectId any more. An owner of the workspace without one is new where a task was in projects
 * of personal areas alone. Any other role of the workspace may be hidden from the actor.
 */
export function describeNewReaders(
  actor: Actor,
  projectId: string,
  readers: Reader[],
): Promise<NewReader[] | null> {
  return withActingAccount(actor, async (client) => {
    const project = await client.query("SELECT 1 FROM project WHERE id = $1", [
      projectId,
    ]);
    if (!project.rowCount) return null;
    const { rows } = await client.query<NewReader>(
      `SELECT u.id, u.name, COALESCE(s.name, r.name) AS "roleName", ${EXTERNAL_SQL} AS external
         FROM unnest($1::uuid[], $2::uuid[]) AS n (account_id, project_id)
         JOIN project p ON p.id = n.project_id
         JOIN auth_user u ON u.id = n.account_id
         JOIN workspace_member wm ON wm.workspace_id = p.workspace_id AND wm.user_id = u.id
         LEFT JOIN role r ON r.id = wm.role_id
         LEFT JOIN LATERAL (${strongestRoleSql("p.id", "u.id")}) s ON true
        ORDER BY lower(u.name), lower(u.email), u.id`,
      [readers.map(({ id }) => id), readers.map((reader) => reader.projectId)],
    );
    return rows;
  });
}

export type AddToProjectResult =
  | { status: "ok"; task: Task; subtree: Subtree }
  | SharingRefusal
  | VersionConflict;

/**
 * Adds a task to a further project of its workspace, at the end. Everybody who sees that project
 * then sees the whole task. What is in the project already stays as it is. A task that comes from
 * personal areas into the team is only for those who reach it there then: an assignee who may not
 * edit it there is no longer assigned.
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
    await holdLists(client, before.projectId);
    // Somebody else may have added it in the meantime.
    const ends = await selectEnds(client, taskId, projectId);
    if (ends.status !== "ok") return ends;
    if (!ends.editable) return { status: "forbidden" as const };
    const below = await selectAffected(client, ends, false, scope);
    if (below.status !== "ok") return below;
    const added = ends.assigned ? below.ids : [ends.taskId, ...below.ids];
    let entering: string[] = [];
    let fitted: string[] = [];
    if (added.length > 0) {
      if (ends.archived) return { status: "archived" as const };
      entering = ends.personal ? [] : await selectPrivate(client, added);
      await lockTasks(client, [ends.taskId, ...below.ids], entering.length > 0);
      const conflict = await lockVersion(client, "task", ends.taskId, version);
      if (conflict) return conflict;
      await joinProject(client, ends, added);
      if (!ends.personal) {
        const released = await selectReleased(client, entering, null);
        await countTasks(client, ends.workspaceId, added, released);
        await releaseAgents(client, entering);
      }
      // Back where it was created, a task follows the lists there again.
      fitted = await fitTasks(client, added);
    }
    const task = (await selectTask(client, ends.taskId)) as Task;
    const affected = await selectDependentTasks(client, below.ids);
    // The others hear of a project in a personal area only by this.
    if (ends.personal) await recordTasks(client, fitted);
    if (added.length > 0) await recordJoined(client, ends, added, entering);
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
 * Locks the tasks as far as the actor may edit them, the others change in nothing but this project, and
 * compares the version of the one that was named.
 */
async function lockRemoved(
  client: PoolClient,
  { taskId, editable }: Ends,
  ids: string[],
  version: number,
): Promise<VersionConflict | null> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM task WHERE id = ANY ($1::uuid[]) AND app.has_task_permission(id, 'project.edit')",
    [ids],
  );
  await lockTasks(
    client,
    rows.map(({ id }) => id),
    true,
  );
  if (editable) return lockVersion(client, "task", taskId, version);
  const current = await client.query<{ version: number }>(
    "SELECT version FROM task WHERE id = $1",
    [taskId],
  );
  const currentVersion = current.rows[0]!.version;
  return currentVersion === version
    ? null
    : { status: "version_conflict", currentVersion };
}

/**
 * Takes a task out of a project, but never out of its last one. An assignee who could edit it only
 * there is no longer assigned. Out of a project in a personal area it goes with the right to read it.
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
    const conflict = await lockRemoved(client, ends, removed, version);
    if (conflict) return conflict;
    const affected = await selectDependentTasks(client, below.ids);
    const left = await leaveProject(client, ends, removed);
    await recordLeft(client, ends, removed, left);
    return {
      status: "removed" as const,
      subtree: { affected, hidden: below.hidden },
    };
  });
}

/**
 * Moving a task back: only these tasks leave, and those in stayed remain where they are besides,
 * because they were there before the move.
 */
export type MoveRevert = { tasks: string[]; stayed: string[] };

export type ProjectMove = {
  from: string;
  to: string;
  scope?: SubtreeScope;
};

/** An archived one can only be left. */
export type MoveProject = { id: string; name: string; archived: boolean };

/** The projects of the workspace between which the actor may move tasks. */
export function listMoveProjects(
  actor: Actor,
  workspaceId: string,
): Promise<MoveProject[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<MoveProject>(
      `SELECT p.id, p.name, p.archived_at IS NOT NULL AS archived
         FROM project p
        WHERE p.workspace_id = $1 AND app.may_share_tasks_of(p.id)
        ORDER BY lower(p.name), p.id`,
      [workspaceId],
    );
    return rows;
  });
}

type MoveRefusal =
  | SharingRefusal
  | { status: "same_project" }
  /** The task is not in the project it should leave. */
  | { status: "not_in_source" };

type MoveEnds = {
  status: "ok";
  source: Ends;
  target: Ends;
};

/**
 * Both ends of a move, by the rules of adding to the one and removing from the other. An archived
 * target is refused also when the task is in it already.
 */
async function selectMoveEnds(
  client: PoolClient,
  taskId: string,
  { from, to }: ProjectMove,
): Promise<MoveEnds | MoveRefusal> {
  const source = await selectEnds(client, taskId, from);
  if (source.status !== "ok") return source;
  if (from.toLowerCase() === to.toLowerCase()) {
    return { status: "same_project" };
  }
  if (!source.assigned) return { status: "not_in_source" };
  const target = await selectEnds(client, taskId, to);
  if (target.status !== "ok") return target;
  if (!source.editable) return { status: "forbidden" };
  if (target.archived) return { status: "archived" };
  return { status: "ok", source, target };
}

/** The tasks that leave the source, and of those the ones that join the target. */
async function selectMoved(
  client: PoolClient,
  { source, target }: MoveEnds,
  scope: SubtreeScope,
): Promise<
  | { status: "ok"; leaving: string[]; joining: string[]; hidden: number }
  | SubtreeRefusal
> {
  const below = await selectSubtree(client, source.taskId, scope);
  if (below.status !== "ok") return below;
  // Whoever may take tasks out of the source sees all of them, so a hidden one is not in it.
  const { rows } = await client.query<{
    id: string;
    there: boolean;
    shareable: boolean;
  }>(
    `SELECT t.id, app.may_share_task(t.id) AS shareable,
            EXISTS (SELECT 1 FROM task_project tp
                     WHERE tp.task_id = t.id AND tp.project_id = $3) AS there
       FROM task t
      WHERE t.id = ANY ($1::uuid[])
        AND EXISTS (SELECT 1 FROM task_project tp
                     WHERE tp.task_id = t.id AND tp.project_id = $2)
      ORDER BY t.id <> $4, t.created_at, t.id`,
    [
      [source.taskId, ...below.ids],
      source.projectId,
      target.projectId,
      source.taskId,
    ],
  );
  const joining = rows.filter(({ there }) => !there);
  const refused = joining.filter(({ shareable }) => !shareable);
  if (refused.length > 0) {
    return {
      status: "subtasks_forbidden",
      tasks: await selectDependentTasks(
        client,
        refused.map(({ id }) => id),
      ),
      hidden: 0,
    };
  }
  return {
    status: "ok",
    leaving: rows.map(({ id }) => id),
    joining: joining.map(({ id }) => id),
    hidden: below.hidden,
  };
}

export type MovePreview =
  | ({
      status: "ok";
      /** Whether a member of the source would no longer see one of the tasks. */
      losesAccess: boolean;
      /** Number of tasks below that would move along. */
      subtasks: number;
    } & Consequences)
  | MoveRefusal;

/**
 * What moveTaskToProject would do, without its check of required fields. Needs the same
 * permissions and changes nothing.
 */
export async function previewProjectMove(
  actor: Actor,
  taskId: string,
  move: ProjectMove,
): Promise<MovePreview> {
  const result = await withActingAccount(actor, async (client) => {
    const ends = await selectMoveEnds(client, taskId, move);
    if (ends.status !== "ok") return ends;
    const moved = await selectMoved(client, ends, move.scope ?? "subtree");
    if (moved.status !== "ok") return moved;
    const { source, target } = ends;
    const { rows } = await client.query<{ loses: boolean }>(
      `SELECT EXISTS (SELECT 1
                        FROM app.accounts_with_permission($2, 'project.view') AS m (id),
                             unnest($1::uuid[]) AS t (id)
                       WHERE app.lacks_after_move(m.id, t.id, $2, $3, 'project.view')) AS loses`,
      [moved.leaving, source.projectId, target.projectId],
    );
    return {
      status: "ok" as const,
      ...(await selectConsequences(
        client,
        moved.leaving,
        source.projectId,
        target.projectId,
      )),
      losesAccess: rows[0]!.loses,
      subtasks: moved.leaving.length - 1,
    };
  });
  if (result.status !== "ok") return result;
  const { readers, ...preview } = result;
  const newReaders = await describeNewReaders(actor, move.to, readers);
  if (!newReaders) return { status: "project_not_found" };
  return { ...preview, newReaders };
}

export type MoveToProjectResult =
  | {
      status: "moved";
      task: Task;
      /** The tasks below that moved along. */
      subtree: Subtree;
      released: { taskId: string; assignee: string }[];
      /** Where the task stood in the source, in the form moveTask takes. */
      placement: { section: string | null; after: string | null };
      /** Passed to moveTaskToProject as it is, this moves back what was moved. */
      undo: ProjectMove & { version: number; revert: MoveRevert };
    }
  /** Nothing was moved: fields that the target requires are empty. */
  | {
      status: "incomplete";
      /** Of the task itself; customFields can fill them in the same move. */
      missing: RequiredField[];
      /** Tasks below that lack one. */
      subtasks: DependentTask[];
    }
  | InvalidFieldValue
  | MoveRefusal
  | VersionConflict;

/**
 * Moves a task from one project to another in one transaction: it leaves from, is in to
 * afterwards and keeps its other projects. Where it is in to already it only leaves from. Tasks
 * below move along as far as they are in from. An assignee who may not edit it then is no longer
 * assigned, and the status and type follow the lists that apply then.
 */
export function moveTaskToProject(
  actor: Actor,
  taskId: string,
  input: ProjectMove & {
    version: number;
    /** Values for the task itself, written with the move. */
    customFields?: Record<string, unknown>;
    revert?: MoveRevert;
  },
): Promise<MoveToProjectResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectMoveEnds(client, taskId, input);
    if (before.status !== "ok") return before;
    await lockHierarchy(client, before.source.workspaceId);
    await holdLists(client, before.target.projectId);
    await lockOrder(client, before.source.projectId);
    const ends = await selectMoveEnds(client, taskId, input);
    if (ends.status !== "ok") return ends;
    const { source, target } = ends;
    const moved = await selectMoved(client, ends, input.scope ?? "subtree");
    if (moved.status !== "ok") return moved;
    const main = source.taskId;
    const only = input.revert?.tasks.map((id) => id.toLowerCase());
    const stayed = input.revert?.stayed.map((id) => id.toLowerCase()) ?? [];
    const chosen = (id: string) => id === main || !only || only.includes(id);
    const joining = moved.joining.filter(chosen);
    const leaving = moved.leaving.filter(
      (id) => chosen(id) && !stayed.includes(id),
    );
    const all = [...new Set([...joining, ...leaving, main])];
    await lockTasks(client, all, true);
    const conflict = await lockVersion(client, "task", main, input.version);
    if (conflict) return conflict;

    const old = (await selectTask(client, main)) as Task;
    const current = await client.query<{ id: string }>(
      "SELECT project_id AS id FROM task_project WHERE task_id = $1",
      [main],
    );
    const entering = target.personal
      ? []
      : await selectPrivate(client, joining);
    // Those that will still have one of the team, where no field of a personal area counts.
    const shared = target.personal
      ? await selectShared(client, all, source.projectId)
      : all;
    const possible = [...current.rows.map(({ id }) => id), target.projectId];
    const fields = await checkFieldValues(client, {
      workspaceId: source.workspaceId,
      projectIds: shared.includes(main)
        ? await selectOfTeam(client, possible)
        : possible,
      target: "task",
      // What a personal area requires counts no more either.
      taskId: entering.includes(main) ? undefined : main,
      values: input.customFields,
      current: old.customFields,
    });
    if (fields.status === "invalid") return fields;
    // Moving back is no new entry into a project: what lacked a value there before still may.
    const bound = joining.filter(
      (id) => !target.personal || !shared.includes(id),
    );
    if (!input.revert) {
      const values = { ...old.customFields };
      for (const { field, value } of fields.changes) values[field.id] = value;
      const missing = bound.includes(main)
        ? await unmetRequirements(
            client,
            { projectIds: [target.projectId] },
            values,
          )
        : [];
      const lacking = await client.query<{ id: string }>(
        `SELECT DISTINCT t.id
           FROM unnest($1::uuid[]) AS t (id)
           JOIN project_field b ON b.project_id = $2 AND b.target = 'task' AND b.required
           JOIN field_definition f ON f.id = b.definition_id AND NOT f.archived
          WHERE NOT EXISTS (SELECT 1 FROM field_value v
                             WHERE v.task_id = t.id AND v.definition_id = b.definition_id)`,
        [bound.filter((id) => id !== main), target.projectId],
      );
      if (missing.length > 0 || lacking.rows.length > 0) {
        return {
          status: "incomplete" as const,
          missing,
          subtasks: await selectDependentTasks(
            client,
            lacking.rows.map(({ id }) => id),
          ),
        };
      }
    }

    const placement = await selectStanding(client, source.projectId, main);
    if (joining.length > 0) await joinProject(client, target, joining);
    // After joining: a field of the target is one of the task only now.
    await writeFieldValues(
      client,
      source.workspaceId,
      { column: "task_id", id: main },
      fields.changes,
    );
    await recordHistories(
      client,
      source.workspaceId,
      fields.changes.map(({ field, value }) => ({
        taskId: main,
        field: `customFields.${field.id}`,
        oldValue: old.customFields[field.id] ?? null,
        newValue: value,
      })),
    );
    const left = await leaveProject(client, source, leaving, {
      changed: [
        ...(target.personal ? [] : source.personal ? joining : all),
        ...(fields.changes.length > 0 ? [main] : []),
      ],
      joined: joining,
      entering,
    });
    await recordTeamEntry(client, entering);
    const task = (await selectTask(client, main)) as Task;
    const affected = await selectDependentTasks(
      client,
      all.filter((id) => id !== main),
    );
    if (target.personal) await recordJoined(client, target, joining);
    await recordLeft(client, source, leaving, left);
    if (source.personal && !target.personal) {
      await recordNeighbours(client, joining);
    }
    return {
      status: "moved" as const,
      task,
      subtree: { affected, hidden: moved.hidden },
      released: left.released,
      placement,
      undo: {
        from: target.projectId,
        to: source.projectId,
        scope: input.scope ?? "subtree",
        version: task.version,
        revert: {
          tasks: leaving,
          stayed: leaving.filter((id) => !joining.includes(id)),
        },
      },
    };
  });
}

/** The tasks that a project of the team has besides this one, hidden ones included. */
async function selectShared(
  client: PoolClient,
  ids: string[],
  besides: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `SELECT t.id FROM unnest($1::uuid[]) AS t (id)
      WHERE app.count_hidden_projects(t.id) > 0 OR EXISTS (
        SELECT 1 FROM task_project tp JOIN place pl ON pl.id = tp.project_id
         WHERE tp.task_id = t.id AND tp.project_id <> $2 AND pl.area_id IS NULL)`,
    [ids, besides],
  );
  return rows.map(({ id }) => id);
}

async function selectOfTeam(
  client: PoolClient,
  projectIds: string[],
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM place WHERE id = ANY ($1::uuid[]) AND area_id IS NULL",
    [projectIds],
  );
  return rows.map(({ id }) => id);
}

/** The section of the task in the project and the task it stands behind there. */
async function selectStanding(
  client: PoolClient,
  projectId: string,
  taskId: string,
): Promise<{ section: string | null; after: string | null }> {
  const { rows } = await client.query<{
    section: string | null;
    after: string | null;
  }>(
    `SELECT own.section_id AS section,
            (SELECT o.task_id FROM task_project o JOIN task t ON t.id = o.task_id
              WHERE o.project_id = own.project_id
                AND o.section_id IS NOT DISTINCT FROM own.section_id
                AND (o.position, o.task_id) < (own.position, own.task_id)
              ORDER BY o.position DESC, o.task_id DESC LIMIT 1) AS after
       FROM task_project own WHERE own.project_id = $1 AND own.task_id = $2`,
    [projectId, taskId],
  );
  return rows[0]!;
}
