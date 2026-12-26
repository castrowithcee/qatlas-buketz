import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { recordCopies, recordMovedFiles } from "@/lib/files";
import { storeCopies } from "@/lib/pages/copy-files";
import {
  movePageFiles,
  NO_FILES,
  UNREAD,
  withPages,
  type CopyRefusal,
  type PageFiles,
  type Within,
} from "@/lib/pages/move-files";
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
import { followSoon } from "./content-sql";
import {
  prepareBoardFiles,
  previewPlacement,
  type BoardMovePreview,
} from "./move";
import {
  boardHolders,
  type BoardFileOptions,
  type BoardFiles,
} from "./move-files";
import { UUID, type Board, type BoardPlace } from "./read";
import {
  checkMove,
  finish,
  lockBoard,
  selectSource,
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

/** A board in the trash of the place; null when there is none or without project.edit there. */
export function getTrashedBoard(
  actor: Actor,
  place: BoardPlace,
  boardId: string,
): Promise<TrashedBoard | null> {
  if (!UUID.test(place.id) || !UUID.test(boardId)) return Promise.resolve(null);
  return withActingAccount(actor, async (client) => {
    const { kind, id } = place;
    if (!(await clientHasPlacePermission(client, kind, id, "project.edit"))) {
      return null;
    }
    const { rows } = await withTrash(client, () =>
      client.query<TrashedBoard>(
        `SELECT ${COLUMNS} FROM board b
          WHERE b.place_id = $1 AND b.id = $2 AND b.deleted_at IS NOT NULL`,
        [id, boardId],
      ),
    );
    return rows[0] ?? null;
  });
}

/**
 * The same without knowing its place. The policy of the database asks for project.edit where it
 * lies.
 */
export function findTrashedBoard(
  actor: Actor,
  workspaceId: string,
  boardId: string,
): Promise<(TrashedBoard & { placeId: string }) | null> {
  if (!UUID.test(workspaceId) || !UUID.test(boardId)) {
    return Promise.resolve(null);
  }
  return withActingAccount(actor, async (client) => {
    const { rows } = await withTrash(client, () =>
      client.query<TrashedBoard & { placeId: string }>(
        `SELECT ${COLUMNS}, b.place_id AS "placeId" FROM board b
          WHERE b.workspace_id = $1 AND b.id = $2 AND b.deleted_at IS NOT NULL`,
        [workspaceId, boardId],
      ),
    );
    return rows[0] ?? null;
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

/** One transaction with the open trash. */
const withinTrash =
  (actor: Actor): Within =>
  (fn) =>
    withActingAccount(actor, (client) => withTrash(client, () => fn(client)));

/** Like prepareBoardMove, for a board in the trash. */
export async function prepareBoardReturn(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  version: number,
  copyLeft = false,
  known?: BoardFiles,
): Promise<BoardFiles | CopyRefusal> {
  if (!UUID.test(boardId)) return { read: [], copies: [], changes: [] };
  return prepareBoardFiles(
    actor,
    boardId.toLowerCase(),
    target,
    { version, copyLeft },
    known,
    "trash",
    withinTrash(actor),
  );
}

/**
 * Takes a board out of the trash. Without a target it returns to its place, another one is like a
 * move there, with the same rights, and its files go along or are copied as they are then.
 */
export function restoreBoard(
  actor: Actor,
  boardId: string,
  version: number,
  target?: BoardPlace,
  { copyLeft, prepared: given }: BoardFileOptions = {},
): Promise<
  | { status: "restored"; board: Board; files: PageFiles }
  | BoardMoveRefusal
  | CopyRefusal
  | VersionConflict
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  const id = boardId.toLowerCase();
  const restore = (prepared: BoardFiles) =>
    withActingAccount(actor, async (client) => {
      const restored = await withTrash(client, async () => {
        const source = await selectSource(client, id, "trash");
        if (source.status !== "ok") return source;
        const { workspaceId, placeId: from } = source;
        if (target) {
          const checked = await checkMove(client, source, target);
          if (checked.status !== "ok") return checked;
        }
        const placeId = target?.id.toLowerCase() ?? from;
        const places = [...new Set([from, placeId])];
        const refused = await lockBoard(client, id, version, places);
        if (refused) return refused;
        const files =
          places.length > 1
            ? await movePageFiles(client, [id], from, placeId, prepared.read)
            : NO_FILES;
        if (!files) return UNREAD;
        await client.query(
          "UPDATE board SET deleted_at = NULL, place_id = $2 WHERE id = $1",
          [id, placeId],
        );
        return { status: "ok" as const, workspaceId, placeId, from, files };
      });
      if (restored.status !== "ok") return restored;
      const { workspaceId, placeId, from, files } = restored;
      if (copyLeft && files.left.length > 0) {
        files.copied = await storeCopies(
          boardHolders(actor),
          client,
          actor,
          placeId,
          [id],
          files,
          prepared,
        );
      }
      await followMissedContent(client, actor, id);
      const board = await finish(client, workspaceId, placeId, id);
      await recordMovedFiles(client, files.moving, from, placeId);
      await recordCopies(client, files.copied);
      return { status: "restored" as const, board, files };
    });
  return withPages(
    actor,
    given,
    async (known) =>
      target
        ? prepareBoardReturn(actor, id, target, version, copyLeft, known)
        : // Where it was, no file changes its place.
          known,
    restore,
  );
}

/** The job that follows the content passes over a board in the trash, so it is due again afterwards. */
async function followMissedContent(
  client: PoolClient,
  actor: Actor,
  boardId: string,
): Promise<void> {
  const { rowCount } = await client.query(
    `SELECT 1 FROM board_head h
      WHERE h.board_id = $1 AND h.revision > 0
        AND NOT EXISTS (SELECT 1 FROM board_content c
                         WHERE c.board_id = h.board_id AND c.revision >= h.revision)`,
    [boardId],
  );
  if (rowCount) await followSoon(client, actor, boardId);
}

/** What restoring the board in the place would do. Refused like the restoration. */
export const previewBoardRestoration = (
  actor: Actor,
  boardId: string,
  target: BoardPlace,
): Promise<BoardMovePreview> =>
  previewPlacement(actor, boardId, target, "trash", withinTrash(actor));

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
