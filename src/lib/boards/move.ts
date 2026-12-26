import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import type { VersionConflict } from "@/lib/db/version";
import { recordCopies, recordMovedFiles } from "@/lib/files";
import {
  NO_FILES_PREVIEW,
  prepareFiles,
  previewPageFiles,
  storeCopies,
  type PageFilesPreview,
} from "@/lib/pages/copy-files";
import {
  movePageFiles,
  NO_FILES,
  UNREAD,
  withPages,
  type CopyRefusal,
  type PageFiles,
  type Within,
} from "@/lib/pages/move-files";
import { compareReaders, type PlaceReader } from "@/lib/places/target";
import { recordChange } from "@/lib/sync";
import {
  boardHolders,
  type BoardFileOptions,
  type BoardFiles,
} from "./move-files";
import { UUID, readBoard, type Board, type BoardPlace } from "./read";
import {
  checkMove,
  finish,
  lockBoard,
  selectSource,
  type BoardMoveRefusal,
} from "./write";

/** Moving a board to another place of its workspace, with the files that nothing else uses. */

export type BoardMovePreview =
  | {
      status: "ok";
      /** Who sees the target but not the place the board is in now. */
      newReaders: PlaceReader[];
      /** Who sees the place the board is in now but not the target. */
      losingReaders: PlaceReader[];
      /** Of the files that lie where the board is now. */
      files: PageFilesPreview;
    }
  | BoardMoveRefusal;

/**
 * What everything that puts a board into another place knows and does in front of its transaction.
 * Nothing for a move that will be refused, which says why itself. Without a version for a preview.
 */
export function prepareBoardFiles(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  { version, copyLeft }: { version?: number; copyLeft?: boolean },
  known?: BoardFiles,
  from?: "trash",
  within: Within = (fn) => withActingAccount(actor, fn),
): Promise<BoardFiles | CopyRefusal> {
  return prepareFiles(
    boardHolders(actor, from),
    actor,
    within,
    async (client) => {
      const source = await selectSource(client, boardId, from);
      if (source.status !== "ok") return null;
      if (version !== undefined && version !== source.version) return null;
      const checked = await checkMove(client, source, target);
      return checked.status === "ok" && checked.moves
        ? { from: source.placeId, pages: [boardId] }
        : null;
    },
    copyLeft ? target : null,
    known,
  );
}

/** Reads what the board shows, and copies with copyLeft what stays, in front of moveBoard. */
export async function prepareBoardMove(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  version: number,
  copyLeft = false,
): Promise<BoardFiles | CopyRefusal> {
  if (!UUID.test(boardId)) return { read: [], copies: [], changes: [] };
  const id = boardId.toLowerCase();
  return prepareBoardFiles(actor, id, target, { version, copyLeft });
}

/** What putting the board into the place would do. Refused like that, changes nothing. */
export async function previewPlacement(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  from?: "trash",
  within: Within = (fn) => withActingAccount(actor, fn),
): Promise<BoardMovePreview> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const id = boardId.toLowerCase();
  const select = ({ read }: BoardFiles) =>
    within(async (client) => {
      const source = await selectSource(client, id, from);
      if (source.status !== "ok") return source;
      const checked = await checkMove(client, source, target);
      if (checked.status !== "ok") return checked;
      const files = checked.moves
        ? await previewPageFiles(client, [id], source.placeId, read)
        : NO_FILES_PREVIEW;
      if (!files) return UNREAD;
      return {
        status: "ok" as const,
        ...(await compareReaders(client, source.placeId, target.id)),
        files,
      };
    });
  return (await withPages(
    actor,
    undefined,
    () => prepareBoardFiles(actor, id, target, {}, undefined, from, within),
    select,
  )) as BoardMovePreview;
}

export const previewBoardMove = (
  actor: Actor,
  boardId: string,
  target: BoardPlace,
): Promise<BoardMovePreview> => previewPlacement(actor, boardId, target);

/**
 * Moves a board to another place of its workspace, with project.edit in both, and project.manage in
 * the old one when it goes into or out of a personal area. In its own place nothing changes. The
 * files that nothing else uses go along, the others only as copies with copyLeft. Throws a
 * ConversionError when somebody keeps changing them meanwhile.
 */
export function moveBoard(
  actor: Actor,
  boardId: string,
  target: BoardPlace,
  version: number,
  { copyLeft, prepared: given }: BoardFileOptions = {},
): Promise<
  | { status: "moved"; board: Board; files: PageFiles }
  | BoardMoveRefusal
  | CopyRefusal
  | VersionConflict
> {
  if (!UUID.test(boardId)) return Promise.resolve({ status: "not_found" });
  const id = boardId.toLowerCase();
  const targetId = target.id.toLowerCase();
  const move = (prepared: BoardFiles) =>
    withActingAccount(actor, async (client) => {
      const source = await selectSource(client, id);
      if (source.status !== "ok") return source;
      const { workspaceId, placeId } = source;
      const checked = await checkMove(client, source, target);
      if (checked.status !== "ok") return checked;
      const places = checked.moves ? [placeId, targetId] : [placeId];
      const refused = await lockBoard(client, id, version, places);
      if (refused) return refused;
      if (!checked.moves) {
        const board = await readBoard(client, id);
        return { status: "moved" as const, board, files: NO_FILES };
      }
      const files = await movePageFiles(
        client,
        [id],
        placeId,
        targetId,
        prepared.read,
      );
      if (!files) return UNREAD;
      const { rows } = await client.query<{ version: number }>(
        "UPDATE board SET place_id = $2 WHERE id = $1 RETURNING version",
        [id, targetId],
      );
      if (copyLeft && files.left.length > 0) {
        files.copied = await storeCopies(
          boardHolders(actor),
          client,
          actor,
          targetId,
          [id],
          files,
          prepared,
        );
      }
      // Its members learn nothing about where the board went.
      await recordChange(client, {
        workspaceId,
        projectId: placeId,
        objectType: "board",
        objectId: id,
        kind: "delete",
        version: rows[0]!.version,
      });
      const board = await finish(client, workspaceId, targetId, id);
      await recordMovedFiles(client, files.moving, placeId, targetId);
      await recordCopies(client, files.copied);
      return { status: "moved" as const, board, files };
    });
  return withPages(
    actor,
    given,
    (known) =>
      prepareBoardFiles(actor, id, target, { version, copyLeft }, known),
    move,
  );
}
