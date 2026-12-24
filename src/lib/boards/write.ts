import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { clientHasPlacePermission } from "@/lib/permissions";
import {
  checkTarget,
  compareReaders,
  lockPlaces,
  type PlaceReader,
} from "@/lib/places/target";
import { recordChange } from "@/lib/sync";
import { UUID, readBoard, type Board, type BoardPlace } from "./read";
import { BOARD_NAME_MAX_LENGTH, normalizeBoardName } from "./rules";

/**
 * Creating a board, its name and its place. Every change names the version it is based on. The
 * database counts it up and notes who made the change.
 */

export type BoardRefusal = {
  status:
    | "not_found"
    | "forbidden"
    /** The place of the board, or the one it would go to, is only read. */
    | "archived";
};
export type InvalidName = { status: "invalid"; field: "name"; message: string };

const INVALID_NAME: InvalidName = {
  status: "invalid",
  field: "name",
  message: `The name is empty, longer than ${BOARD_NAME_MAX_LENGTH} characters or holds control characters.`,
};

/** A board as somebody finds it who wants to change it. */
type Source = {
  workspaceId: string;
  placeId: string;
  version: number;
  /** Of its place. */
  archived: boolean;
};

/** Takes no lock, for previews too. One in the trash needs the open trash, see trash.ts. */
export async function selectSource(
  client: PoolClient,
  boardId: string,
  from: "place" | "trash" = "place",
): Promise<({ status: "ok" } & Source) | BoardRefusal> {
  const { rows } = await client.query<Source & { editable: boolean }>(
    `SELECT b.workspace_id AS "workspaceId", b.place_id AS "placeId", b.version,
            EXISTS (SELECT 1 FROM project x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL)
              OR EXISTS (SELECT 1 FROM teamspace x WHERE x.id = b.place_id AND x.archived_at IS NOT NULL) AS archived,
            app.has_place_permission(b.place_id, 'project.edit') AS editable
       FROM board b WHERE b.id = $1 AND (b.deleted_at IS NOT NULL) = $2`,
    [boardId, from === "trash"],
  );
  if (!rows[0]) return { status: "not_found" };
  const { editable, ...source } = rows[0];
  if (!editable) return { status: "forbidden" };
  return source.archived ? { status: "archived" } : { status: "ok", ...source };
}

/**
 * Locks the places from the outside in, so that none is archived meanwhile, and then the board if it
 * still has the version. Every change of its place counts one, so it is where it was found then.
 */
export async function lockBoard(
  client: PoolClient,
  boardId: string,
  version: number,
  placeIds: string[],
): Promise<BoardRefusal | VersionConflict | null> {
  await lockPlaces(client, placeIds);
  const places = await client.query<{ open: boolean }>(
    "SELECT app.place_is_open(p.id) AS open FROM unnest($1::uuid[]) AS p (id)",
    [[...placeIds].sort()],
  );
  if (!places.rows.every(({ open }) => open)) return { status: "archived" };
  const { rows } = await client.query<{ version: number }>(
    "SELECT version FROM board WHERE id = $1 FOR UPDATE",
    [boardId],
  );
  if (!rows[0]) return { status: "not_found" };
  return rows[0].version === version
    ? null
    : { status: "version_conflict", currentVersion: rows[0].version };
}

/** Records the board as it is now and returns it. */
export async function finish(
  client: PoolClient,
  workspaceId: string,
  placeId: string,
  boardId: string,
): Promise<Board> {
  const board = await readBoard(client, boardId);
  await recordChange(client, {
    workspaceId,
    projectId: placeId,
    objectType: "board",
    objectId: board.id,
    kind: "upsert",
    version: board.version,
  });
  return board;
}

/** Creates an empty board. Needs project.edit in the place. */
export function createBoard(
  actor: Actor,
  place: BoardPlace,
  input: { name: string },
): Promise<{ status: "created"; board: Board } | BoardRefusal | InvalidName> {
  const name = normalizeBoardName(input.name);
  if (name === null) return Promise.resolve(INVALID_NAME);
  return withActingAccount(actor, async (client) => {
    const may = (permission: "project.view" | "project.edit") =>
      clientHasPlacePermission(client, place.kind, place.id, permission);
    if (!(await may("project.view"))) return { status: "not_found" as const };
    if (!(await may("project.edit"))) return { status: "forbidden" as const };
    const found = await client.query<{ workspaceId: string; open: boolean }>(
      `SELECT workspace_id AS "workspaceId", app.place_is_open(id) AS open
         FROM place WHERE id = $1`,
      [place.id],
    );
    const { workspaceId, open } = found.rows[0]!;
    if (!open) return { status: "archived" as const };
    const id = randomUUID();
    await client.query(
      `INSERT INTO board (id, workspace_id, place_id, name, created_by, created_by_token)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id, workspaceId, place.id, name, actor.accountId, actor.tokenId ?? null],
    );
    return {
      status: "created" as const,
      board: await finish(client, workspaceId, place.id, id),
    };
  });
}

/** Gives a board another name. The one it has already changes nothing. */
export async function renameBoard(
  actor: Actor,
  boardId: string,
  input: { version: number; name: string },
): Promise<
  | { status: "changed"; board: Board }
  | BoardRefusal
  | InvalidName
  | VersionConflict
> {
  const name = normalizeBoardName(input.name);
  if (name === null) return INVALID_NAME;
  if (!UUID.test(boardId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, boardId);
    if (source.status !== "ok") return source;
    const { workspaceId, placeId } = source;
    const refused = await lockBoard(client, boardId, input.version, [placeId]);
    if (refused) return refused;
    const { rowCount } = await client.query(
      "UPDATE board SET name = $2 WHERE id = $1 AND name <> $2",
      [boardId, name],
    );
    return {
      status: "changed" as const,
      board: rowCount
        ? await finish(client, workspaceId, placeId, boardId)
        : await readBoard(client, boardId),
    };
  });
}

export type BoardMoveRefusal =
  | BoardRefusal
  /** No place of this workspace that the actor sees, or none it may edit in. */
  | { status: "place_not_found" | "place_forbidden" };

/** Whether the board may go to the place, and whether that is another one. */
export async function checkMove(
  client: PoolClient,
  source: Source,
  target: BoardPlace,
): Promise<{ status: "ok"; moves: boolean } | BoardMoveRefusal> {
  const place = await checkTarget(client, source.workspaceId, target);
  if (place.status !== "ok") return place;
  return place.archived
    ? { status: "archived" }
    : { status: "ok", moves: target.id.toLowerCase() !== source.placeId };
}

export type BoardMovePreview =
  | {
      status: "ok";
      /** Who sees the target but not the place the board is in now. */
      newReaders: PlaceReader[];
      /** Who sees the place the board is in now but not the target. */
      losingReaders: PlaceReader[];
    }
  | BoardMoveRefusal;

/** What moving the board to the place would do. Refused like the move, changes nothing. */
export async function previewMove(
  client: PoolClient,
  source: Source,
  target: BoardPlace,
): Promise<BoardMovePreview> {
  const checked = await checkMove(client, source, target);
  if (checked.status !== "ok") return checked;
  return {
    status: "ok",
    ...(await compareReaders(client, source.placeId, target.id)),
  };
}

export function previewBoardMove(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
): Promise<BoardMovePreview> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, boardId);
    return source.status === "ok"
      ? previewMove(client, source, target)
      : source;
  });
}

/**
 * Moves a board to another place of its workspace, with project.edit in both. In its own place
 * nothing changes.
 */
export function moveBoard(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  version: number,
): Promise<
  { status: "moved"; board: Board } | BoardMoveRefusal | VersionConflict
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  const targetId = target.id.toLowerCase();
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, boardId);
    if (source.status !== "ok") return source;
    const { workspaceId, placeId } = source;
    const checked = await checkMove(client, source, target);
    if (checked.status !== "ok") return checked;
    const places = checked.moves ? [placeId, targetId] : [placeId];
    const refused = await lockBoard(client, boardId, version, places);
    if (refused) return refused;
    if (!checked.moves) {
      return {
        status: "moved" as const,
        board: await readBoard(client, boardId),
      };
    }
    const { rows } = await client.query<{ id: string; version: number }>(
      "UPDATE board SET place_id = $2 WHERE id = $1 RETURNING id, version",
      [boardId, targetId],
    );
    // Its members learn nothing about where the board went.
    await recordChange(client, {
      workspaceId,
      projectId: placeId,
      objectType: "board",
      objectId: rows[0]!.id,
      kind: "delete",
      version: rows[0]!.version,
    });
    return {
      status: "moved" as const,
      board: await finish(client, workspaceId, targetId, boardId),
    };
  });
}
