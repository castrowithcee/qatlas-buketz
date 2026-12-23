import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { selectEnd } from "./end";
import { lockHierarchy } from "./hierarchy";
import { recordHistories } from "./history";
import { selectTask, type Task } from "./index";
import {
  recordDeletedTasks,
  recordNeighbours,
  recordTaskIn,
  recordTasks,
} from "./record";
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
async function withTrash<T>(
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
const COLUMNS = `t.id, t.title, ${forHistory(instant("t.deleted_at"))} AS "deletedAt",
  ${utcDate("t.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("t", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN r.sees THEN ${restorableUntil("t.workspace_id", "t.deleted_at")}
       ELSE ${restorableDay("t.workspace_id", "t.deleted_at")} END AS "restorableUntil",
  CASE WHEN t.deleted_with <> t.id AND app.has_task_trash_permission(t.deleted_with)
       THEN t.deleted_with END AS "deletedWith", t.version`;
// Through its projects, because app.has_task_permission is false for every deleted task.
const RIGHTS_SQL = `(SELECT EXISTS (SELECT 1 FROM task_project h WHERE h.task_id = t.id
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
    const may = (
      permission: "project.view" | "project.edit" | "project.history",
    ) => clientHasProjectPermission(client, projectId, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const key = (await may("project.history"))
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

async function selectProjectIds(
  client: Pick<PoolClient, "query">,
  taskId: string,
): Promise<string[]> {
  const result = await client.query<{ id: string }>(
    "SELECT project_id AS id FROM task_project WHERE task_id = $1 ORDER BY project_id",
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

/**
 * Takes a task out of the trash, with everything that belongs to it and for all its projects, and
 * with it the tasks below that were deleted together with it. Needs project.edit in a project of
 * each. A task that another one took along can come back alone: it has no parent then until that
 * one is restored as well.
 */
export async function restoreTask(
  actor: Actor,
  taskId: string,
  version: number,
): Promise<RestoreTaskResult> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const select = async () =>
        (
          await client.query<{ id: string; workspaceId: string }>(
            `SELECT id, workspace_id AS "workspaceId" FROM task
              WHERE id = $1 AND deleted_at IS NOT NULL`,
            [taskId],
          )
        ).rows[0];
      const before = await select();
      if (!before) return { status: "not_found" as const };
      await lockHierarchy(client, before.workspaceId);
      // Somebody else may have restored it in the meantime.
      const found = await select();
      if (!found) return { status: "not_found" as const };
      const together = await client.query<{ id: string | null }>(
        "SELECT id FROM app.tasks_deleted_with($1) AS id",
        [found.id],
      );
      const { ids, hidden } = splitHidden(together.rows);
      if (hidden > 0) {
        return { status: "subtasks_forbidden" as const, tasks: [], hidden };
      }
      const all = [found.id, ...ids];
      await lockTasks(client, all);
      const conflict = await lockVersion(client, "task", found.id, version);
      if (conflict) return conflict;
      expectAll(
        await client.query(
          "UPDATE task SET deleted_at = NULL, deleted_with = NULL WHERE id = ANY ($1::uuid[])",
          [all],
        ),
        all,
      );
      return { status: "ok" as const, ...found, ids, all };
    });
    if (restored.status !== "ok") return restored;
    const { id, ids, all, workspaceId } = restored;
    await recordHistories(
      client,
      workspaceId,
      all.map((taskId) => ({
        taskId,
        field: "restored",
        oldValue: null,
        newValue: null,
      })),
    );
    const task = (await selectTask(client, id)) as Task;
    const affected = await selectDependentTasks(client, ids);
    await recordTasks(client, all);
    await recordNeighbours(client, all);
    return {
      status: "restored" as const,
      task,
      subtree: { affected, hidden: 0 },
    };
  });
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
        await recordTaskIn(client, workspaceId, projectId, task, "delete");
      }
    });
  }
}
