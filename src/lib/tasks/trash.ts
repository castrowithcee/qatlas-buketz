import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { clientHasProjectPermission } from "@/lib/permissions";
import { selectNeighbours } from "./dependencies";
import { recordHistory } from "./history";
import { selectTask, type Task } from "./index";
import { recordTask } from "./record";
import { entryActor, instant, micros, type EntryActor } from "./sql";

/**
 * The trash for tasks. The database hides a deleted task from everybody and everything, only the
 * operations here reach it, and only with project.edit. After 30 days (app.trash_until) the worker
 * deletes it for good.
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
  deletedAt: string;
  deletedBy: EntryActor;
  restorableUntil: string;
  version: number;
};
const COLUMNS = `t.id, t.title, ${instant("t.deleted_at")} AS "deletedAt",
  ${entryActor("t", "deleted_by", "deleted_token_name")} AS "deletedBy",
  ${instant("app.trash_until(t.deleted_at)")} AS "restorableUntil", t.version`;

/** The time of the deletion in microseconds and the id of the last task of a page. */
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
    const key = micros("t.deleted_at");
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedTask }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM task_project tp JOIN task t ON t.id = tp.task_id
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

export type DeleteTaskResult =
  | { status: "deleted"; task: TrashedTask }
  | {
      status:
        | "not_found"
        | "forbidden"
        /** The task also belongs to a project in which the actor may not edit. */
        | "other_projects";
    }
  | VersionConflict;

/** Puts a task into the trash, for all of its projects. Needs project.edit in each of them. */
export async function deleteTask(
  actor: Actor,
  taskId: string,
  version: number,
): Promise<DeleteTaskResult> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const access = await client.query<{
      id: string;
      workspaceId: string;
      editable: boolean;
      deletable: boolean;
    }>(
      `SELECT t.id, t.workspace_id AS "workspaceId",
              app.has_task_permission(t.id, 'project.edit') AS editable,
              app.may_delete_task(t.id) AS deletable
         FROM task t WHERE t.id = $1`,
      [taskId],
    );
    const found = access.rows[0];
    if (!found) return { status: "not_found" as const };
    if (!found.editable) return { status: "forbidden" as const };
    if (!found.deletable) return { status: "other_projects" as const };
    const conflict = await lockVersion(client, "task", found.id, version);
    if (conflict) return conflict;

    // Both are out of reach once the task is deleted.
    const neighbours = await selectNeighbours(client, found.id);
    await recordHistory(client, found, [
      { field: "deleted", oldValue: null, newValue: null },
    ]);
    await client.query(
      "UPDATE task SET deleted_at = clock_timestamp() WHERE id = $1",
      [found.id],
    );
    const trashed = await withTrash(client, () =>
      client.query<TrashedTask>(
        `SELECT ${COLUMNS} FROM task t WHERE t.id = $1`,
        [found.id],
      ),
    );
    const task = trashed.rows[0]!;
    const projectIds = await selectProjectIds(client, found.id);
    await recordTask(client, found.workspaceId, projectIds, task, "delete");
    for (const other of neighbours) {
      await recordTask(client, found.workspaceId, other.projectIds, other);
    }
    return { status: "deleted" as const, task };
  });
}

export type RestoreTaskResult =
  | { status: "restored"; task: Task }
  /** Also for a task that is not in the trash, or no longer. */
  | { status: "not_found" }
  | VersionConflict;

/** Takes a task out of the trash, with everything that belongs to it and for all its projects. */
export async function restoreTask(
  actor: Actor,
  taskId: string,
  version: number,
): Promise<RestoreTaskResult> {
  if (!UUID.test(taskId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const found = await client.query<{ id: string; workspaceId: string }>(
        `SELECT id, workspace_id AS "workspaceId" FROM task
          WHERE id = $1 AND deleted_at IS NOT NULL`,
        [taskId],
      );
      if (!found.rows[0]) return { status: "not_found" as const };
      const conflict = await lockVersion(client, "task", taskId, version);
      if (conflict) return conflict;
      await client.query("UPDATE task SET deleted_at = NULL WHERE id = $1", [
        taskId,
      ]);
      return { status: "ok" as const, ...found.rows[0] };
    });
    if (restored.status !== "ok") return restored;
    const { id, workspaceId } = restored;
    await recordHistory(client, restored, [
      { field: "restored", oldValue: null, newValue: null },
    ]);
    const task = (await selectTask(client, id)) as Task;
    const projectIds = await selectProjectIds(client, id);
    const neighbours = await selectNeighbours(client, id);
    await recordTask(client, workspaceId, projectIds, task);
    for (const other of neighbours) {
      await recordTask(client, workspaceId, other.projectIds, other);
    }
    return { status: "restored" as const, task };
  });
}

/**
 * Deletes for good what has been in the trash for 30 days. For the worker: it acts for no account,
 * and to such a transaction the policies show nothing but these tasks.
 */
export async function purgeTrashedTasks(): Promise<void> {
  const expired = await query<{ id: string }>(
    `SELECT id FROM task
      WHERE deleted_at IS NOT NULL AND app.trash_until(deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  // One transaction each: recording locks the sequence of the workspace.
  for (const { id } of expired.rows) {
    await withTransaction(async (client) => {
      const projectIds = await selectProjectIds(client, id);
      const gone = await client.query<{ workspaceId: string; version: number }>(
        `DELETE FROM task WHERE id = $1 AND app.trash_until(deleted_at) <= now()
         RETURNING workspace_id AS "workspaceId", version`,
        [id],
      );
      if (!gone.rows[0]) return;
      const { workspaceId, version } = gone.rows[0];
      await recordTask(
        client,
        workspaceId,
        projectIds,
        { id, version },
        "delete",
      );
    });
  }
}
