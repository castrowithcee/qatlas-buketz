import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { releaseAgents } from "./agent";
import { resumeDescriptions } from "./description-follow";
import { selectEnd } from "./end";
import { seesTimes } from "./filter";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import { selectTask, type Task } from "./index";
import { fitTasks, holdLists } from "./lists";
import { describeNewReaders, type NewReader } from "./projects";
import {
  recordDeletedTasks,
  recordLostTasks,
  recordNeighbours,
  recordPurgedTask,
  recordTasks,
} from "./record";
import { lockOrder } from "./sections";
import { shortIdSql } from "./short-id";
import {
  entryActor,
  instant,
  micros,
  restorableDay,
  restorableUntil,
  utcDate,
  utcDayKey,
  type EntryActor,
} from "./sql";
import {
  expectAll,
  lockTasks,
  selectDependentTasks,
  selectSubtree,
  splitHidden,
  type Subtree,
  type SubtreeRefusal,
} from "./subtree";

/**
 * The trash for tasks. The database hides a deleted task from everybody and everything, only the
 * operations here reach it, and only with project.edit. When the time its workspace keeps the trash
 * is over (app.trash_until), the worker deletes it for good.
 *
 * Deleting takes everything below the task along, and restoring brings back what one deletion
 * took. What had been deleted before stays in the trash.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
export async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.task_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedTask = {
  id: string;
  shortId: string;
  title: string;
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** The task whose deletion took this one along. Null when the actor may not restore that one. */
  deletedWith: string | null;
  version: number;
};
const forHistory = (value: string) => `CASE WHEN r.sees THEN ${value} END`;
const COLUMNS = `t.id, ${shortIdSql("t.id")} AS "shortId", t.title, ${forHistory(instant("t.deleted_at"))} AS "deletedAt",
  ${utcDate("t.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("t", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN r.sees THEN ${restorableUntil("t.workspace_id", "t.deleted_at")}
       ELSE ${restorableDay("t.workspace_id", "t.deleted_at")} END AS "restorableUntil",
  CASE WHEN t.deleted_with <> t.id AND app.has_task_trash_permission(t.deleted_with)
       THEN t.deleted_with END AS "deletedWith", t.version`;
// Through its projects, because app.has_task_permission is false for every deleted task.
const RIGHTS_SQL = `(SELECT EXISTS (SELECT 1 FROM task_project h WHERE h.task_id = t.id AND h.grants
    AND h.project_id IN (SELECT app.places_with_permission('project.history'))) AS sees OFFSET 0) r`;

/**
 * The time of the deletion and the id of the last task of a page: in microseconds with
 * project.history in the project, else only its day.
 */
export type TrashCursor = { key: string; id: string };
export type ListTrashResult =
  | { status: "ok"; items: TrashedTask[]; next: TrashCursor | null }
  | { status: "not_found" | "forbidden" };

/** The deleted tasks of a project that can still be restored, the last deleted one first. */
export function listTrashedTasks(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: TrashCursor | null },
): Promise<ListTrashResult> {
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasProjectPermission(client, projectId, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const key = (await seesTimes(client, [projectId]))
      ? micros("t.deleted_at")
      : utcDayKey("t.deleted_at");
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedTask }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM task_project tp JOIN task t ON t.id = tp.task_id
          CROSS JOIN LATERAL ${RIGHTS_SQL}
          WHERE tp.project_id = $1 AND t.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, t.id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, t.id DESC
          LIMIT $4`,
        [
          projectId,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      status: "ok" as const,
      items: page.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

/** One task in the trash of this project; null also when the actor may not restore there. */
export function getTrashedTask(
  actor: Actor,
  projectId: string,
  taskId: string,
): Promise<TrashedTask | null> {
  if (!UUID.test(projectId) || !UUID.test(taskId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    if (
      !(await clientHasProjectPermission(client, projectId, "project.edit"))
    ) {
      return null;
    }
    const { rows } = await withTrash(client, () =>
      client.query<TrashedTask>(
        `SELECT ${COLUMNS} FROM task_project tp JOIN task t ON t.id = tp.task_id
          CROSS JOIN LATERAL ${RIGHTS_SQL}
          WHERE tp.project_id = $1 AND t.id = $2 AND t.deleted_at IS NOT NULL`,
        [projectId, taskId],
      ),
    );
    return rows[0] ?? null;
  });
}

/** Those that give rights to the task: who only has it shown in a further one learned nothing of it. */
async function selectProjectIds(
  client: Pick<PoolClient, "query">,
  taskId: string,
): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    "SELECT project_id AS id FROM task_project WHERE task_id = $1 AND grants ORDER BY project_id",
    [taskId],
  );
  return result.rows.map(({ id }) => id);
}

type DeletionRefusal =
  | {
      status:
        | "not_found"
        | "forbidden"
        /** The task also belongs to a project in which the actor may not edit. */
        | "other_projects";
    }
  | SubtreeRefusal;

/** What deleting the task would take, or why the actor may not do it. */
async function selectDeletion(
  client: PoolClient,
  taskId: string,
): Promise<
  | { status: "ok"; id: string; workspaceId: string; below: string[] }
  | DeletionRefusal
> {
  const task = await selectEnd(client, taskId);
  if (!task) return { status: "not_found" };
  if (!task.editable) return { status: "forbidden" };
  const below = await selectSubtree(client, task.id);
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM task WHERE id = ANY ($1::uuid[]) AND NOT app.may_delete_task(id)",
    [[task.id, ...(below.status === "ok" ? below.ids : [])]],
  );
  const refused = rows.map(({ id }) => id);
  if (refused.includes(task.id)) return { status: "other_projects" };
  if (below.status !== "ok") return below;
  if (refused.length + below.hidden > 0) {
    return {
      status: "subtasks_forbidden",
      tasks: await selectDependentTasks(client, refused),
      hidden: below.hidden,
    };
  }
  const { id, workspaceId } = task;
  return { status: "ok", id, workspaceId, below: below.ids };
}

/**
 * How many tasks below would go into the trash with the task, and until when they could be
 * restored if it were deleted now. Needs the same permissions as deleting it and changes nothing.
 */
export function previewDeletion(
  actor: Actor,
  taskId: string,
): Promise<
  | { status: "ok"; subtasks: number; restorableUntil: string | null }
  | DeletionRefusal
> {
  return withActingAccount(actor, async (client) => {
    const found = await selectDeletion(client, taskId);
    if (found.status !== "ok") return found;
    const { rows } = await client.query<{ until: string | null }>(
      `SELECT ${restorableUntil("$1", "now()")} AS until`,
      [found.workspaceId],
    );
    return {
      status: "ok" as const,
      subtasks: found.below.length,
      restorableUntil: rows[0]!.until,
    };
  });
}

export type DeleteTaskResult =
  | { status: "deleted"; task: TrashedTask; subtree: Subtree }
  | DeletionRefusal
  | VersionConflict;

/**
 * Puts a task with everything below it into the trash, for all of their projects. Needs
 * project.edit in each of them.
 */
export function deleteTask(
  actor: Actor,
  taskId: string,
  version: number,
): Promise<DeleteTaskResult> {
  return withActingAccount(actor, async (client) => {
    const before = await selectEnd(client, taskId);
    if (!before) return { status: "not_found" as const };
    if (!before.editable) return { status: "forbidden" as const };
    await lockHierarchy(client, before.workspaceId);
    const found = await selectDeletion(client, taskId);
    if (found.status !== "ok") return found;
    const { id, workspaceId, below } = found;
    const deleted = [id, ...below];
    await lockTasks(client, deleted);
    const conflict = await lockVersion(client, "task", id, version);
    if (conflict) return conflict;

    // Out of reach once the tasks are deleted.
    const affected = await selectDependentTasks(client, below);
    await recordHistories(
      client,
      workspaceId,
      deleted.map((taskId) => ({
        taskId,
        field: "deleted",
        oldValue: null,
        newValue: null,
      })),
    );
    // One time for all of them, so that they also leave the trash together.
    expectAll(
      await client.query(
        `UPDATE task SET deleted_at = (SELECT clock_timestamp()), deleted_with = $2
          WHERE id = ANY ($1::uuid[])`,
        [deleted, id],
      ),
      deleted,
    );
    const trashed = await withTrash(client, () =>
      client.query<TrashedTask>(
        `SELECT ${COLUMNS} FROM task t CROSS JOIN LATERAL ${RIGHTS_SQL}
          WHERE t.id = ANY ($1::uuid[]) ORDER BY t.id`,
        [deleted],
      ),
    );
    await recordDeletedTasks(client, trashed.rows);
    await recordNeighbours(client, deleted);
    return {
      status: "deleted" as const,
      task: trashed.rows.find((task) => task.id === id)!,
      subtree: { affected, hidden: 0 },
    };
  });
}

export type RestoreTaskResult =
  | { status: "restored"; task: Task; subtree: Subtree }
  /** Also for a task that is not in the trash, or no longer. */
  | { status: "not_found" }
  | SubtreeRefusal
  | VersionConflict;

/** Why the tasks may not come back in the project that was asked for. */
export type RestoreTargetRefusal =
  | {
      status:
        | "project_not_found"
        | "project_forbidden"
        | "other_workspace"
        | "archived";
    }
  | {
      /** The actor may not take the tasks out of these projects, in which they were. */
      status: "former_projects_forbidden";
      projects: { id: string; name: string }[];
      /** Number of further ones that the actor does not see. */
      hidden: number;
    };

type Trashed = { id: string; workspaceId: string };

/** A task in the trash that the actor may restore. Needs the open trash, like the next ones. */
async function selectTrashed(
  client: PoolClient,
  taskId: string,
): Promise<Trashed | undefined> {
  const { rows } = await client.query<Trashed>(
    `SELECT id, workspace_id AS "workspaceId" FROM task
      WHERE id = $1 AND deleted_at IS NOT NULL`,
    [taskId],
  );
  return rows[0];
}

/** The tasks below that the same deletion took. */
async function selectDeletedTogether(
  client: PoolClient,
  taskId: string,
): Promise<{ status: "ok"; ids: string[] } | SubtreeRefusal> {
  const { rows } = await client.query<{ id: string | null }>(
    "SELECT id FROM app.tasks_deleted_with($1) AS id",
    [taskId],
  );
  const { ids, hidden } = splitHidden(rows);
  return hidden > 0
    ? { status: "subtasks_forbidden", tasks: [], hidden }
    : { status: "ok", ids };
}

type Relocation = {
  projectId: string;
  /** The tasks that are not in the project yet. */
  added: string[];
  /** The assignments to other projects, which end. */
  left: { taskId: string; projectId: string; isPersonal: boolean }[];
};

/**
 * What changes when the tasks come back in this project alone, or why they may not: like taking them
 * out of every other project they are in, and adding them to this one.
 */
async function selectRelocation(
  client: PoolClient,
  workspaceId: string,
  taskIds: string[],
  projectId: string,
): Promise<({ status: "ok" } & Relocation) | RestoreTargetRefusal> {
  if (!UUID.test(projectId)) return { status: "project_not_found" };
  const target = (
    await client.query<{
      id: string;
      workspaceId: string;
      archived: boolean;
      editable: boolean;
      shareable: boolean;
    }>(
      `SELECT p.id, p.workspace_id AS "workspaceId", p.archived_at IS NOT NULL AS archived,
              app.has_project_permission(p.id, 'project.edit') AS editable,
              app.may_share_tasks_of(p.id) AS shareable
         FROM project p WHERE p.id = $1`,
      [projectId],
    )
  ).rows[0];
  if (!target) return { status: "project_not_found" };
  if (!target.editable) return { status: "project_forbidden" };
  if (target.workspaceId !== workspaceId) return { status: "other_workspace" };

  const former = await client.query<{ id: string | null; allowed: boolean }>(
    "SELECT project_id AS id, allowed FROM app.trashed_task_projects($1::uuid[])",
    [taskIds],
  );
  const refused = former.rows.filter(
    ({ id, allowed }) => id !== target.id && !allowed,
  );
  if (refused.length > 0) {
    const { ids, hidden } = splitHidden(refused);
    const named = await client.query<{ id: string; name: string }>(
      "SELECT id, name FROM project WHERE id = ANY ($1::uuid[]) ORDER BY lower(name), id",
      [ids],
    );
    return {
      status: "former_projects_forbidden",
      projects: named.rows,
      hidden,
    };
  }

  // The actor sees all of them now.
  const { rows } = await client.query<Relocation["left"][number]>(
    `SELECT tp.task_id AS "taskId", tp.project_id AS "projectId",
            pl.area_id IS NOT NULL AS "isPersonal"
       FROM task_project tp JOIN place pl ON pl.id = tp.project_id
      WHERE tp.task_id = ANY ($1::uuid[]) ORDER BY tp.project_id, tp.task_id`,
    [taskIds],
  );
  const there = new Set(
    rows.flatMap((row) => (row.projectId === target.id ? row.taskId : [])),
  );
  const added = taskIds.filter((id) => !there.has(id));
  if (added.length > 0) {
    if (!target.shareable) return { status: "project_forbidden" };
    if (target.archived) return { status: "archived" };
  }
  const left = rows.filter((row) => row.projectId !== target.id);
  return { status: "ok", projectId: target.id, added, left };
}

/** The tasks whose assignee may not edit in the project. */
async function selectUnassignable(
  client: PoolClient,
  taskIds: string[],
  projectId: string,
): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM app.trashed_tasks_assigned_without($1::uuid[], $2) AS id",
    [taskIds, projectId],
  );
  return rows.map(({ id }) => id);
}

export type TaskRestorationPreview =
  | {
      status: "ok";
      /** Number of tasks below that come back along. */
      subtasks: number;
      /** Who sees the project, but did not see all of the tasks where they were. */
      newReaders: NewReader[];
      /** Whether an assignee may not edit in the project and one of the tasks belongs to nobody then. */
      releasesAssignee: boolean;
    }
  | { status: "not_found" }
  | SubtreeRefusal
  | RestoreTargetRefusal;

/** What restoring the task in that project would do. Refused like it, changes nothing. */
export async function previewTaskRestoration(
  actor: Actor,
  taskId: string,
  projectId: string,
): Promise<TaskRestorationPreview> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  const result = await withActingAccount(actor, (client) =>
    withTrash(client, async () => {
      const found = await selectTrashed(client, taskId);
      if (!found) return { status: "not_found" as const };
      const below = await selectDeletedTogether(client, found.id);
      if (below.status !== "ok") return below;
      const all = [found.id, ...below.ids];
      const moved = await selectRelocation(
        client,
        found.workspaceId,
        all,
        projectId,
      );
      if (moved.status !== "ok") return moved;
      const readers = await client.query<{ id: string }>(
        "SELECT id FROM app.new_readers_of_trashed_tasks($1::uuid[], $2) AS id",
        [moved.added, moved.projectId],
      );
      const released = await selectUnassignable(client, all, moved.projectId);
      return {
        status: "ok" as const,
        subtasks: below.ids.length,
        readers: readers.rows.map(({ id }) => id),
        releasesAssignee: released.length > 0,
      };
    }),
  );
  if (result.status !== "ok") return result;
  const { readers, ...preview } = result;
  const newReaders = await describeNewReaders(
    actor,
    projectId,
    readers.map((id) => ({ id, projectId })),
  );
  return newReaders
    ? { ...preview, newReaders }
    : { status: "project_not_found" };
}

/**
 * Takes a task out of the trash, with everything that belongs to it, and with it the tasks below
 * that were deleted together with it. A task that another one took along can come back alone: it has
 * no parent then until that one is restored as well.
 *
 * Without a project they return to all of theirs, which needs project.edit in a project of each.
 * With one they are in that project alone afterwards: without the sections, attachments and origins
 * of the others, with a status and type of its lists, and without an assignee who may not edit there.
 * That needs project.edit in every project they leave and in the new one, or project.manage where
 * sharing is left to the managers.
 */
export function restoreTask(
  actor: Actor,
  taskId: string,
  version: number,
): Promise<RestoreTaskResult>;
export function restoreTask(
  actor: Actor,
  taskId: string,
  version: number,
  projectId: string | undefined,
): Promise<RestoreTaskResult | RestoreTargetRefusal>;
export async function restoreTask(
  actor: Actor,
  taskId: string,
  version: number,
  projectId?: string,
): Promise<RestoreTaskResult | RestoreTargetRefusal> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const before = await selectTrashed(client, taskId);
      if (!before) return { status: "not_found" as const };
      await lockHierarchy(client, before.workspaceId);
      // Somebody else may have restored it in the meantime.
      const found = await selectTrashed(client, taskId);
      if (!found) return { status: "not_found" as const };
      const below = await selectDeletedTogether(client, found.id);
      if (below.status !== "ok") return below;
      const { ids } = below;
      const all = [found.id, ...ids];
      if (projectId && UUID.test(projectId)) await holdLists(client, projectId);
      let moved: Relocation | null = null;
      if (projectId !== undefined) {
        const target = await selectRelocation(
          client,
          found.workspaceId,
          all,
          projectId,
        );
        if (target.status !== "ok") return target;
        if (target.added.length + target.left.length > 0) moved = target;
      }
      for (const id of new Set(moved?.left.map((row) => row.projectId))) {
        await lockOrder(client, id);
      }
      await lockTasks(client, all, moved !== null);
      const conflict = await lockVersion(client, "task", found.id, version);
      if (conflict) return conflict;
      const released = moved
        ? await selectUnassignable(client, all, moved.projectId)
        : [];
      const assignees = await client.query<{ id: string; assignee: string }>(
        "SELECT id, assignee_id AS assignee FROM task WHERE id = ANY ($1::uuid[])",
        [released],
      );
      expectAll(
        await client.query(
          `UPDATE task SET deleted_at = NULL, deleted_with = NULL,
                           assignee_id = CASE WHEN id = ANY ($2::uuid[]) THEN NULL ELSE assignee_id END
            WHERE id = ANY ($1::uuid[])`,
          [all, released],
        ),
        all,
      );
      return {
        status: "ok" as const,
        ...found,
        ids,
        all,
        moved,
        released: assignees.rows,
      };
    });
    if (restored.status !== "ok") return restored;
    const { id, ids, all, workspaceId, moved, released } = restored;
    if (moved) {
      await relocate(client, workspaceId, moved);
      await releaseAgents(client, all);
    }
    // After the projects, so that webhooks of those that the tasks left are not told where they are.
    await recordHistories(client, workspaceId, [
      ...all.map((taskId) => ({
        taskId,
        field: "restored",
        oldValue: null,
        newValue: null,
      })),
      ...(moved?.added ?? []).map((taskId) => ({
        taskId,
        field: "projects",
        oldValue: null,
        newValue: moved!.projectId,
      })),
      ...(moved?.left ?? []).map(({ taskId, projectId }) => ({
        taskId,
        field: "projects",
        oldValue: projectId,
        newValue: null,
      })),
      ...released.map(({ id, assignee }) => ({
        taskId: id,
        field: "assignee",
        oldValue: assignee,
        newValue: null,
      })),
    ]);
    if (moved) await fitTasks(client, all);
    const task = (await selectTask(client, id)) as Task;
    const affected = await selectDependentTasks(client, ids);
    await resumeDescriptions(client, actor, all);
    // The projects that the tasks left were told of the deletion already.
    if (moved) await recordLostTasks(client);
    await recordTasks(client, all);
    await recordNeighbours(client, all, {
      wereKnown: moved?.left.some(({ isPersonal }) => !isPersonal),
    });
    return {
      status: "restored" as const,
      task,
      subtree: { affected, hidden: 0 },
    };
  });
}

/** Added first: a task is always in a project, and the policies ask for a right in one of them. */
async function relocate(
  client: PoolClient,
  workspaceId: string,
  { projectId, added, left }: Relocation,
): Promise<void> {
  expectAll(
    await client.query(
      `INSERT INTO task_project (task_id, project_id, workspace_id)
       SELECT t.id, $2, $3 FROM unnest($1::uuid[]) WITH ORDINALITY AS t (id, number)
        ORDER BY t.number`,
      [added, projectId, workspaceId],
    ),
    added,
  );
  const leaving = left.map(({ taskId }) => taskId);
  expectAll(
    await client.query(
      "DELETE FROM task_project WHERE task_id = ANY ($1::uuid[]) AND project_id <> $2",
      [leaving, projectId],
    ),
    leaving,
  );
}

/**
 * Deletes for good what has been in the trash for as long as its workspace keeps it. For the
 * worker: it acts for no account, and to such a transaction the policies show nothing but these
 * tasks.
 */
export async function purgeTrashedTasks(): Promise<void> {
  const expired = await query<{ id: string }>(
    `SELECT id FROM task
      WHERE deleted_at IS NOT NULL AND app.trash_until(workspace_id, deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  // One transaction each: recording locks the sequence of the workspace.
  for (const { id } of expired.rows) {
    await withTransaction(async (client) => {
      const projectIds = await selectProjectIds(client, id);
      const gone = await client.query<{ workspaceId: string; version: number }>(
        `DELETE FROM task WHERE id = $1 AND app.trash_until(workspace_id, deleted_at) <= now()
         RETURNING workspace_id AS "workspaceId", version`,
        [id],
      );
      if (!gone.rows[0]) return;
      const { workspaceId, version } = gone.rows[0];
      const task = { id, version };
      for (const projectId of projectIds) {
        await recordPurgedTask(client, workspaceId, projectId, task);
      }
    });
  }
}
