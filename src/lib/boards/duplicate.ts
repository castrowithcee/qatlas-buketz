import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount, withSharedTransaction } from "@/lib/db";
import {
  areCurrent,
  copyContents,
  CopyError,
  recordCopies,
  releaseCopies,
  selectCopyable,
  type FileCopy,
} from "@/lib/files";
import { errorFields, log } from "@/lib/log";
import { ConversionError } from "@/lib/pages/collab";
import type { CopyRefusal } from "@/lib/pages/move-files";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";
import { checkTarget, lockPlaces } from "@/lib/places/target";
import {
  addSymbol,
  getSymbolForExport,
  type ExportedSymbol,
} from "@/lib/symbols";
import { insertChange, selectRevision } from "./content-sql";
import {
  BoardDocument,
  fileOf,
  withFile,
  type BoardElement,
  type BoardLook,
} from "./format";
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

export type BoardCopyRefusal = BoardMoveRefusal | InvalidBoard | CopyRefusal;

export type PreparedDuplicate = {
  status: "prepared";
  workspaceId: string;
  /** The place of the board without another one. */
  target: BoardPlace;
  name: string;
  look: BoardLook;
  /** Shows the copies already. */
  board: BoardDocument;
  /** Of the files that it shows, for another place. */
  copies: FileCopy[];
  symbol: ExportedSymbol | null;
};

/** Those of the files that need a copy to be shown in the target, or why there is none. */
async function selectSources(
  client: PoolClient,
  workspaceId: string,
  target: BoardPlace,
  files: string[],
): Promise<{ status: "ok"; ids: string[] } | BoardCopyRefusal> {
  const place = await checkTarget(client, workspaceId, target, []);
  if (place.status !== "ok") return place;
  if (place.archived) return { status: "archived" };
  const elsewhere = await client.query<{ id: string }>(
    "SELECT id FROM file WHERE id = ANY ($1::uuid[]) AND place_id <> $2",
    [files, target.id],
  );
  const sources = await selectCopyable(
    client,
    elsewhere.rows.map(({ id }) => id),
  );
  return sources.length > COPY_MAX_FILES ||
    sources.reduce((sum, { size }) => sum + size, 0) > COPY_MAX_BYTES
    ? { status: "too_much_to_copy" }
    : { status: "ok", ids: sources.map(({ id }) => id) };
}

/**
 * The current content of a board that the actor sees, and for another place copies of the files it
 * shows, as far as they have a released version. All of it in front of the transaction. Whoever
 * calls it passes the copies on to discardCopies in the end.
 */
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
  const elements = BoardDocument.load(stored.updates).all();
  const { workspaceId, ...home } = place;
  const target = input.target ?? home;
  const symbol = await getSymbolForExport(actor, boardId);
  let copies: FileCopy[] = [];
  const files = new Set(
    elements.flatMap((element) => fileOf(element)?.toLowerCase() ?? []),
  );
  if (target.id.toLowerCase() !== home.id && files.size > 0) {
    const sources = await withActingAccount(actor, (client) =>
      selectSources(client, workspaceId, target, [...files]),
    );
    if (sources.status !== "ok") return sources;
    try {
      copies = await copyContents(actor, target.id, sources.ids);
    } catch (error) {
      if (!(error instanceof CopyError)) throw error;
      log("error", "files of a board not copied", errorFields(error.cause));
      return { status: "copy_failed" };
    }
  }
  return {
    status: "prepared",
    workspaceId,
    target,
    name: normalized,
    look: stored.look,
    board: BoardDocument.create(showingCopies(elements, copies)),
    copies,
    symbol,
  };
}

function showingCopies(
  elements: BoardElement[],
  copies: FileCopy[],
): BoardElement[] {
  const copyOf = new Map(copies.map(({ source, id }) => [source, id]));
  return elements.map((element) => {
    const copy = copyOf.get(fileOf(element)?.toLowerCase() ?? "");
    return copy ? withFile(element, copy) : element;
  });
}

/** Adds a board with this content to an open place of the workspace in which the actor may edit. */
export async function placeBoard(
  client: PoolClient,
  actor: Actor,
  { workspaceId, placeId }: { workspaceId: string; placeId: string },
  {
    id: given,
    name,
    look,
    board,
    symbol,
  }: Pick<PreparedDuplicate, "name" | "look" | "board" | "symbol"> & {
    /** As for insertBoard. */
    id?: string;
  },
): Promise<Board> {
  const at = { workspaceId, placeId };
  const id = await insertBoard(client, actor, at, name, look, given);
  if (board.size > 0) {
    const update = board.state();
    const change = { update, ids: [...board.ids()], newFiles: [] };
    await insertChange(
      client,
      actor,
      { id, workspaceId },
      change,
      () => update,
    );
    if (actor.tokenId !== undefined) {
      await saveVersion(client, id, elementsOf(1, board), "agent");
    }
  }
  const created = await finish(client, workspaceId, placeId, id);
  if (symbol) {
    const image = symbol.image?.content ?? null;
    await addSymbol(actor, { kind: "board", id }, symbol, image);
  }
  return created;
}

/**
 * Creates the new board. Needs project.edit in its place, of the same workspace. Throws a
 * ConversionError when a file has changed since it was copied.
 */
export function duplicateBoard(
  actor: Actor,
  { workspaceId, target, name, look, board, copies, symbol }: PreparedDuplicate,
): Promise<{ status: "created"; board: Board } | BoardMoveRefusal> {
  return withSharedTransaction(actor, async (client) => {
    const place = await checkTarget(client, workspaceId, target, []);
    if (place.status !== "ok") return place;
    await lockPlaces(client, [target.id]);
    const { rows } = await client.query<{ open: boolean }>(
      "SELECT app.place_is_open($1) AS open",
      [target.id],
    );
    if (!rows[0]!.open) return { status: "archived" as const };
    const at = { workspaceId, placeId: target.id.toLowerCase() };
    if (!(await areCurrent(client, copies))) {
      throw new ConversionError("conversion_busy");
    }
    await releaseCopies(client, copies, at.placeId);
    const content = { name, look, board, symbol };
    const created = await placeBoard(client, actor, at, content);
    await recordCopies(
      client,
      copies.map((it) => it.id),
    );
    return { status: "created" as const, board: created };
  });
}
