import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { checkTarget } from "@/lib/places/target";
import { insertChange, selectRevision } from "./content-sql";
import { BoardDocument, fileOf, type BoardLook } from "./format";
import { UUID, type Board, type BoardPlace } from "./read";
import { normalizeBoardName } from "./rules";
import { elementsOf, saveVersion } from "./version-save";
import {
  finish,
  INVALID_NAME,
  insertBoard,
  type BoardMoveRefusal,
  type InvalidBoard,
} from "./write";

export type BoardCopyRefusal =
  | BoardMoveRefusal
  | InvalidBoard
  /** Its images lie where it is, and the other place does not have them. */
  | { status: "has_images" };

export type PreparedDuplicate = {
  status: "prepared";
  workspaceId: string;
  /** The place of the board without another one. */
  target: BoardPlace;
  name: string;
  look: BoardLook;
  board: BoardDocument;
};

/** The current content of a board that the actor sees, in front of the transaction. */
export async function prepareDuplicate(
  actor: Actor,
  boardId: string,
  input: { name?: string; target?: BoardPlace },
): Promise<PreparedDuplicate | BoardCopyRefusal> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const found = await withActingAccount(actor, async (client) => {
    const stored = await selectRevision(client, boardId);
    if (!stored) return null;
    const { rows } = await client.query<
      BoardPlace & {
        workspaceId: string;
      }
    >(
      `SELECT id, kind, workspace_id AS "workspaceId" FROM place WHERE id = $1`,
      [stored.placeId],
    );
    return { stored, place: rows[0]! };
  });
  if (!found) return { status: "not_found" };
  const { stored, place } = found;
  const name = input.name === undefined ? stored.name : input.name;
  const normalized = normalizeBoardName(name);
  if (normalized === null) return INVALID_NAME;
  const board = BoardDocument.create(BoardDocument.load(stored.updates).all());
  const { workspaceId, ...home } = place;
  const target = input.target ?? home;
  if (
    target.id.toLowerCase() !== home.id &&
    board.all().some((element) => fileOf(element))
  ) {
    return { status: "has_images" };
  }
  const { look } = stored;
  return {
    status: "prepared",
    workspaceId,
    target,
    name: normalized,
    look,
    board,
  };
}

/** Creates the new board. Needs project.edit in its place, of the same workspace. */
export function duplicateBoard(
  actor: Actor,
  { workspaceId, target, name, look, board }: PreparedDuplicate,
): Promise<{ status: "created"; board: Board } | BoardMoveRefusal> {
  return withActingAccount(actor, async (client) => {
    const place = await checkTarget(client, workspaceId, target);
    if (place.status !== "ok") return place;
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [target.id],
    );
    if (!rows[0]!.open) return { status: "archived" as const };
    const at = { workspaceId, placeId: target.id.toLowerCase() };
    const id = await insertBoard(client, actor, at, name, look);
    if (board.size > 0) {
      const update = board.state();
      const ids = [...board.ids()];
      const row = { id, workspaceId };
      await insertChange(client, actor, row, { update, ids }, () => update);
      if (actor.tokenId !== undefined) {
        await saveVersion(client, id, elementsOf(1, board), "agent");
      }
    }
    return {
      status: "created" as const,
      board: await finish(client, workspaceId, at.placeId, id),
    };
  });
}
