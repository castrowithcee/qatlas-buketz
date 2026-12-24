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
import { saveSoon } from "./content-sql";
import { DEFAULT_APP_STATE, isColor, lookOf, type BoardLook } from "./format";
import { UUID, readBoard, type Board, type BoardPlace } from "./read";
import { BOARD_NAME_MAX_LENGTH, normalizeBoardName } from "./rules";
import { saveVersion } from "./version-save";

/**
 * Creating a board, what belongs to the board itself, and its place. Every change names the version
 * it is based on. The database counts it up and notes who made the change.
 */

export type BoardRefusal = {
  status:
    | "not_found"
    | "forbidden"
    /** The place of the board, or the one it would go to, is only read. */
    | "archived";
};
export type InvalidBoard = {
  status: "invalid";
  field: "name" | "background";
  message: string;
};

export const INVALID_NAME: InvalidBoard = {
  status: "invalid",
  field: "name",
  message: `The name is empty, longer than ${BOARD_NAME_MAX_LENGTH} characters or holds control characters.`,
};
const INVALID_BACKGROUND: InvalidBoard = {
  status: "invalid",
  field: "background",
  message:
    "The background is neither a color like #ffffff nor the name of a common one.",
};

/** A board as somebody finds it who wants to change it. */
export type Source = {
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
 * For a change of the board itself together with its content. Its version may be any, but whoever
 * changes the board waits until this is done.
 */
export async function lockAnyVersion(
  client: PoolClient,
  boardId: string,
): Promise<({ status: "ok" } & Source) | BoardRefusal> {
  for (;;) {
    const source = await selectSource(client, boardId);
    if (source.status !== "ok") return source;
    const { version, placeId } = source;
    const refused = await lockBoard(client, boardId, version, [placeId]);
    if (!refused) return source;
    // It is locked now, so the next round finds its last version.
    if (refused.status !== "version_conflict") return refused;
  }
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

/** Adds an empty board to an open place in which the actor may edit. */
export async function insertBoard(
  client: PoolClient,
  actor: Actor,
  { workspaceId, placeId }: Pick<Source, "workspaceId" | "placeId">,
  name: string,
  look: BoardLook,
): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO board (id, workspace_id, place_id, name, background, grid_size, grid_enabled,
                        created_by, created_by_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      id,
      workspaceId,
      placeId,
      name,
      look.background,
      look.gridSize,
      look.gridEnabled,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
  return id;
}

/** Creates an empty board. Needs project.edit in the place. */
export function createBoard(
  actor: Actor,
  place: BoardPlace,
  input: { name: string },
): Promise<{ status: "created"; board: Board } | BoardRefusal | InvalidBoard> {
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
    const at = { workspaceId, placeId: place.id };
    const id = await insertBoard(
      client,
      actor,
      at,
      name,
      lookOf(DEFAULT_APP_STATE),
    );
    return {
      status: "created" as const,
      board: await finish(client, workspaceId, place.id, id),
    };
  });
}

/** Needs the lock of the board. */
export async function updateBoard(
  client: PoolClient,
  boardId: string,
  { name, background, gridSize, gridEnabled }: { name: string } & BoardLook,
): Promise<void> {
  await client.query(
    `UPDATE board SET name = $2, background = $3, grid_size = $4, grid_enabled = $5 WHERE id = $1`,
    [boardId, name, background, gridSize, gridEnabled],
  );
}

/**
 * Changes name, background or grid of a board. What is not sent stays, and sending what is there
 * already changes nothing.
 */
export async function changeBoard(
  actor: Actor,
  boardId: string,
  {
    version,
    ...input
  }: { version: number } & Partial<{ name: string } & BoardLook>,
): Promise<
  | { status: "changed"; board: Board }
  | BoardRefusal
  | InvalidBoard
  | VersionConflict
> {
  const name =
    input.name === undefined ? undefined : normalizeBoardName(input.name);
  if (name === null) return INVALID_NAME;
  if (input.background !== undefined && !isColor(input.background)) {
    return INVALID_BACKGROUND;
  }
  if (!UUID.test(boardId)) return { status: "not_found" };
  return withActingAccount(actor, async (client) => {
    const source = await selectSource(client, boardId);
    if (source.status !== "ok") return source;
    const { workspaceId, placeId } = source;
    const refused = await lockBoard(client, boardId, version, [placeId]);
    if (refused) return refused;
    const board = await readBoard(client, boardId);
    const next = { ...board, ...input, name: name ?? board.name };
    const isNew = (
      ["name", "background", "gridSize", "gridEnabled"] as const
    ).some((field) => next[field] !== board[field]);
    if (!isNew) return { status: "changed" as const, board };
    const isAgent = actor.tokenId !== undefined;
    if (isAgent) await saveVersion(client, boardId, null, "before_agent");
    await updateBoard(client, boardId, next);
    const saved =
      isAgent && (await saveVersion(client, boardId, null, "agent"));
    if (!saved) await saveSoon(client, actor, boardId);
    return {
      status: "changed" as const,
      board: await finish(client, workspaceId, placeId, boardId),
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
