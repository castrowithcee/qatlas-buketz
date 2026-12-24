import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import {
  entryActor,
  instant,
  micros,
  restorableDay,
  restorableUntil,
  utcDate,
  utcDayKey,
  type EntryActor,
} from "@/lib/tasks/sql";
import { UUID, type Board, type BoardPlace } from "./read";
import {
  checkMove,
  finish,
  lockBoard,
  previewMove,
  selectSource,
  type BoardMovePreview,
  type BoardMoveRefusal,
  type BoardRefusal,
} from "./write";

/**
 * The trash for boards. The database hides a deleted board from everybody and everything, only the
 * operations here reach it, and only with project.edit in its place. When the time its workspace
 * keeps the trash is over (app.trash_until), the worker deletes it for good.
 */

/** Opens the trash for the queries in fn. Others may follow in the same transaction. */
async function withTrash<T>(
  client: PoolClient,
  fn: () => Promise<T>,
): Promise<T> {
  const open = (value: "on" | "off") =>
    client.query("SELECT set_config('buketz.board_trash', $1, true)", [value]);
  await open("on");
  const result = await fn();
  await open("off");
  return result;
}

export type TrashedBoard = {
  id: string;
  name: string;
  /** Null without project.history, like deletedBy. */
  deletedAt: string | null;
  /** Calendar date in UTC. */
  deletedOn: string;
  deletedBy: EntryActor | null;
  /** Null while nothing ends it. Without project.history only its day, at 00:00 UTC. */
  restorableUntil: string | null;
  /** Needed to restore it. */
  version: number;
};
const SEES =
  "b.place_id IN (SELECT app.places_with_permission('project.history'))";
const forHistory = (value: string) => `CASE WHEN ${SEES} THEN ${value} END`;
const COLUMNS = `b.id, b.name,
  ${forHistory(instant("b.deleted_at"))} AS "deletedAt",
  ${utcDate("b.deleted_at")} AS "deletedOn",
  ${forHistory(entryActor("b", "deleted_by", "deleted_token_name"))} AS "deletedBy",
  CASE WHEN ${SEES} THEN ${restorableUntil("b.workspace_id", "b.deleted_at")}
       ELSE ${restorableDay("b.workspace_id", "b.deleted_at")} END AS "restorableUntil",
  b.version`;

/**
 * The time of the deletion and the id of the last board of a part: in microseconds with
 * project.history in the place, else only its day.
 */
export type BoardTrashCursor = { key: string; id: string };
export type ListBoardTrashResult =
  | { status: "ok"; items: TrashedBoard[]; next: BoardTrashCursor | null }
  | { status: "not_found" | "forbidden" };

/** The deleted boards of a place that can still be restored, the last deleted one first. */
export function listTrashedBoards(
  actor: Actor,
  place: BoardPlace,
  input: { limit: number; after: BoardTrashCursor | null },
): Promise<ListBoardTrashResult> {
  return withActingAccount(actor, async (client) => {
    const may = (
      permission: "project.view" | "project.edit" | "project.history",
    ) => clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const key = (await may("project.history"))
      ? micros("b.deleted_at")
      : utcDayKey("b.deleted_at");
    // One extra row tells whether another part follows.
    const { rows } = await withTrash(client, () =>
      client.query<{ key: string; json: TrashedBoard }>(
        `SELECT ${key}::text AS key,
                (SELECT row_to_json(f) FROM (SELECT ${COLUMNS}) f) AS json
           FROM board b
          WHERE b.place_id = $1 AND b.deleted_at IS NOT NULL
            AND ($2::bigint IS NULL OR (${key}, b.id) < ($2::bigint, $3::uuid))
          ORDER BY ${key} DESC, b.id DESC
          LIMIT $4`,
        [
          place.id,
          input.after?.key ?? null,
          input.after?.id ?? null,
          input.limit + 1,
        ],
      ),
    );
    const items = rows.slice(0, input.limit);
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ json }) => json),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.json.id }
          : null,
    };
  });
}

/** Puts a board into the trash of its place. Needs project.edit there. */
export function deleteBoard(
  actor: Actor,
  boardId: string,
  version: number,
): Promise<
  { status: "deleted"; board: TrashedBoard } | BoardRefusal | VersionConflict
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, boardId);
    if (source.status !== "ok") return source;
    const { workspaceId, placeId } = source;
    const refused = await lockBoard(client, boardId, version, [placeId]);
    if (refused) return refused;
    const board = await withTrash(client, async () => {
      const { rows } = await client.query<TrashedBoard>(
        `UPDATE board b SET deleted_at = (SELECT clock_timestamp()) WHERE b.id = $1
         RETURNING ${COLUMNS}`,
        [boardId],
      );
      return rows[0]!;
    });
    await recordChange(client, {
      workspaceId,
      projectId: placeId,
      objectType: "board",
      objectId: board.id,
      kind: "delete",
      version: board.version,
    });
    return { status: "deleted" as const, board };
  });
}

/**
 * Takes a board out of the trash. Without a target it returns to its place, another one is like a
 * move there: project.edit in both.
 */
export function restoreBoard(
  actor: Actor,
  boardId: string,
  version: number,
  target?: BoardPlace,
): Promise<
  { status: "restored"; board: Board } | BoardMoveRefusal | VersionConflict
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const restored = await withTrash(client, async () => {
      const source = await selectSource(client, boardId, "trash");
      if (source.status !== "ok") return source;
      const { workspaceId, placeId: from } = source;
      if (target) {
        const checked = await checkMove(client, source, target);
        if (checked.status !== "ok") return checked;
      }
      const placeId = target?.id.toLowerCase() ?? from;
      const places = [...new Set([from, placeId])];
      const refused = await lockBoard(client, boardId, version, places);
      if (refused) return refused;
      await client.query(
        "UPDATE board SET deleted_at = NULL, place_id = $2 WHERE id = $1",
        [boardId, placeId],
      );
      return { status: "ok" as const, workspaceId, placeId };
    });
    if (restored.status !== "ok") return restored;
    const { workspaceId, placeId } = restored;
    return {
      status: "restored" as const,
      board: await finish(client, workspaceId, placeId, boardId),
    };
  });
}

/** Who would see the board there and did not where it was. Refused like the restoration. */
export function previewBoardRestoration(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
): Promise<BoardMovePreview> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, (client) =>
    withTrash(client, async () => {
      const source = await selectSource(client, boardId, "trash");
      return source.status === "ok"
        ? previewMove(client, source, target)
        : source;
    }),
  );
}

/**
 * Deletes for good what has been in the trash for as long as its workspace keeps it. For the
 * worker: it acts for no account, and to such a transaction the policies show nothing but these
 * boards.
 */
export async function purgeTrashedBoards(): Promise<void> {
  const expired = await query<{ id: string }>(
    `SELECT id FROM board
      WHERE deleted_at IS NOT NULL AND app.trash_until(workspace_id, deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  // One transaction each: recording locks the sequence of the workspace.
  for (const { id } of expired.rows) {
    await withTransaction(async (client) => {
      const { rows } = await client.query<{
        workspaceId: string;
        placeId: string;
        version: number;
      }>(
        `DELETE FROM board WHERE id = $1 AND app.trash_until(workspace_id, deleted_at) <= now()
         RETURNING workspace_id AS "workspaceId", place_id AS "placeId", version`,
        [id],
      );
      if (!rows[0]) return;
      const { workspaceId, placeId, version } = rows[0];
      await recordChange(client, {
        workspaceId,
        projectId: placeId,
        objectType: "board",
        objectId: id,
        kind: "delete",
        version,
      });
    });
  }
}
