import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import {
  insertChange,
  saveSoon,
  selectRevision,
  selectSince,
  type Position,
  type StoredBoard,
} from "./content-sql";
import {
  BoardCopy,
  BoardDocument,
  BoardView,
  byId,
  conflictsOf,
  type BoardElement,
  type BoardLook,
  type ElementConflict,
  type Patch,
} from "./format";
import { UUID, readBoard, type Board } from "./read";
import {
  elementsOf,
  isVersionDue,
  saveVersion,
  type SavedElements,
} from "./version-save";
import {
  finish,
  lockAnyVersion,
  selectSource,
  updateBoard,
  type BoardRefusal,
  type Source,
} from "./write";

/**
 * Writing the content of a board takes two steps. The first one works out the change and tries it on
 * a copy, which takes a moment for a large board, so it belongs in front of the transaction. The
 * second one stores it under a lock.
 */

export type ContentRefusal =
  | BoardRefusal
  /** The base is older than the day for which it is kept. */
  | { status: "revision_expired" }
  /** The board never had the base. */
  | { status: "unknown_revision" }
  /** Others changed since the base what this would change too. */
  | { status: "element_conflict"; conflicts: ElementConflict[] }
  /** The actor does not see the file, or it does not lie in the place of the board. */
  | { status: "unknown_file"; file: string }
  | { status: "invalid_change" | "board_too_large" };

/** What an author finds. */
export type Found = {
  board: StoredBoard;
  view: BoardView;
  current: Pick<BoardCopy, "get" | "all">;
  /** As it was when the author read it, null when that is the current one or was not named. */
  base: ReadonlyMap<string, BoardElement> | null;
};

export type Made = {
  status: "made";
  patches: Patch[];
  /** The IDs of new elements by the names their author gave them. */
  refs?: Record<string, string>;
  /** Of the board itself, for what replaces everything. */
  details?: { name: string } & BoardLook;
};

export type WriteInput<Refusal> = {
  /** The revision its author has read. What others changed since must not be changed too. */
  revision?: number;
  /**
   * It replaces what is there, which is a version of its own then. And like one with a revision it
   * is worked out again when somebody was faster.
   */
  displaces?: "before_restore" | "before_replace";
  /** Where the board is while the change is worked out. It is stored in its place anyway. */
  from?: "trash";
  /** The files that it names must be there for the actor. Not for what a version brings back. */
  checksFiles: boolean;
  /** Whether the actor may do that at all, besides editing. */
  isAllowed?: (client: PoolClient) => Promise<Refusal | null>;
  make: (found: Found) => Made | ContentRefusal | Refusal;
};

type Change = { update: Uint8Array; ids: string[]; newFiles: string[] };
/** IDs, never content. */
export type WriteReport = {
  refs: Record<string, string>;
  added: string[];
  changed: string[];
  removed: string[];
};
export type PreparedWrite<Refusal> = {
  status: "prepared";
  input: WriteInput<Refusal>;
  at: Position;
  copy: BoardCopy;
  /** Null when the elements are like that already. */
  change: Change | null;
  details: Made["details"];
  report: WriteReport;
  displaced: SavedElements | null;
  result: SavedElements | null;
};

type Read = { board: StoredBoard; base: Uint8Array[] | null; saves: boolean };

const reasonBefore = (
  actor: Actor,
  { displaces }: Pick<WriteInput<never>, "displaces">,
) =>
  displaces ?? (actor.tokenId === undefined ? null : ("before_agent" as const));

async function read<Refusal>(
  client: PoolClient,
  actor: Actor,
  boardId: string,
  input: WriteInput<Refusal>,
): Promise<({ status: "ok" } & Read) | ContentRefusal | Refusal> {
  const source = await selectSource(client, boardId, input.from);
  if (source.status !== "ok") return source;
  const refused = await input.isAllowed?.(client);
  if (refused) return refused;
  const board = await selectRevision(client, boardId);
  if (!board) return { status: "not_found" };
  const { revision } = input;
  let base: Uint8Array[] | null = null;
  if (revision !== undefined && revision !== board.current) {
    if (revision > board.current) return { status: "unknown_revision" };
    const old = await selectRevision(client, boardId, revision);
    if (!old?.isBase) return { status: "revision_expired" };
    base = old.updates;
  }
  const reason = reasonBefore(actor, input);
  // In the trash none is ever due, so there it is decided when it is stored.
  const saves =
    reason !== null &&
    (input.from === "trash" ||
      (await isVersionDue(client, boardId, board.current, reason)));
  return { status: "ok", board, base, saves };
}

function build<Refusal>(
  actor: Actor,
  { board, base, saves }: Read,
  input: WriteInput<Refusal>,
): PreparedWrite<Refusal> | ContentRefusal | Refusal {
  const copy = new BoardCopy(board.updates);
  const before = base && byId(BoardDocument.load(base).all());
  const view = new BoardView(copy, copy.ids());
  const made = input.make({ board, view, current: copy, base: before });
  if (!isMade(made)) return made;
  const { patches, details, refs = {} } = made;
  const conflicts = before ? conflictsOf(patches, before, copy) : [];
  if (conflicts.length > 0) return { status: "element_conflict", conflicts };
  const displaced = saves ? elementsOf(board.current, copy) : null;
  const isKnown = new Set(copy.ids());
  const tried = copy.change(patches);
  if (tried.status === "incomplete") {
    throw new Error("A change made here builds on the board it was made for");
  }
  if (tried.status !== "ok") return { status: tried.status };
  const { change } = tried;
  const ids = change?.ids ?? [];
  const { true: known = [], false: added = [] } = Object.groupBy(ids, (id) =>
    String(isKnown.has(id)),
  );
  return {
    status: "prepared",
    input,
    at: { revision: board.current, generation: board.generation },
    copy,
    change,
    details,
    report: {
      refs,
      added,
      changed: known.filter((id) => copy.get(id)),
      removed: known.filter((id) => !copy.get(id)),
    },
    displaced,
    result:
      actor.tokenId === undefined
        ? null
        : elementsOf(board.current + (change ? 1 : 0), copy),
  };
}

const isMade = (made: unknown): made is Made =>
  (made as { status: string }).status === "made";
const isPrepared = <Refusal>(
  prepared: unknown,
): prepared is PreparedWrite<Refusal> =>
  (prepared as { status: string }).status === "prepared";

/** Works out a change of the current content. `within`: a transaction in which the actor sees the board. */
export async function prepareWrite<Refusal extends { status: string } = never>(
  actor: Actor,
  boardId: string,
  input: WriteInput<Refusal>,
  within: <T>(fn: (client: PoolClient) => Promise<T>) => Promise<T> = (fn) =>
    withActingAccount(actor, fn),
): Promise<PreparedWrite<Refusal> | ContentRefusal | Refusal> {
  if (!UUID.test(boardId)) return { status: "not_found" };
  const found = await within((client) => read(client, actor, boardId, input));
  return "board" in found ? build(actor, found, input) : found;
}

/**
 * The locks of every change of the content: the row of the board, so that it keeps its place and
 * nobody moves it to where the actor may not edit, and then its head, which orders the changes.
 */
export async function lockEditable(
  client: PoolClient,
  boardId: string,
): Promise<({ status: "ok" } & Source) | BoardRefusal> {
  // Locks nothing without the right to edit, which the next step answers.
  await client.query("SELECT 1 FROM board WHERE id = $1 FOR KEY SHARE", [
    boardId,
  ]);
  return selectSource(client, boardId);
}

/** The second lock, only after the first one said that the actor may edit. */
export async function lockHead(
  client: PoolClient,
  boardId: string,
): Promise<Position & { id: string }> {
  const { rows } = await client.query<Position & { id: string }>(
    "SELECT board_id AS id, revision, generation FROM board_head WHERE board_id = $1 FOR UPDATE",
    [boardId],
  );
  return rows[0]!;
}

/**
 * The first file that the actor does not see or that lies elsewhere, without a difference. All
 * others stay where they are until the transaction ends.
 */
export async function findHiddenFile(
  client: PoolClient,
  placeId: string,
  files: string[],
): Promise<string | undefined> {
  if (files.length === 0) return undefined;
  // Before the check: only a query that starts afterwards sees what the wait was for.
  await client.query("SELECT app.hold_files($1::uuid[])", [files]);
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM file WHERE id = ANY ($1::uuid[]) AND place_id = $2",
    [files, placeId],
  );
  const seen = new Set(rows.map(({ id }) => id));
  return files.find((id) => !seen.has(id));
}

/**
 * The same for a change that was joined with what others stored meanwhile, before it is stored
 * itself: a file that the copy knew may be off the board by now, and then the change brings it back.
 */
export async function findHiddenReturn(
  client: PoolClient,
  boardId: string,
  placeId: string,
  copy: BoardCopy,
  change: { ids: string[]; newFiles: string[] },
): Promise<string | undefined> {
  const files = copy.filesOf(change.ids);
  if (files.length === 0) return undefined;
  const now = new BoardCopy((await selectRevision(client, boardId))!.updates);
  const added = now
    .withoutFiles(files)
    .filter((file) => !change.newFiles.includes(file));
  return findHiddenFile(client, placeId, added);
}

export type StoredWrite = {
  status: "stored";
  revision: number;
  report: WriteReport;
  board: Board;
};

/** Stores a prepared change as the next revision, joined with what others stored meanwhile. */
export function storeWrite<Refusal extends { status: string } = never>(
  actor: Actor,
  boardId: string,
  prepared: PreparedWrite<Refusal>,
): Promise<StoredWrite | ContentRefusal | Refusal> {
  return withActingAccount(actor, (client) =>
    storeWithin(client, actor, boardId, prepared),
  );
}

/** The same within a transaction of the actor. */
export async function storeWithin<Refusal extends { status: string } = never>(
  client: PoolClient,
  actor: Actor,
  boardId: string,
  prepared: PreparedWrite<Refusal>,
): Promise<StoredWrite | ContentRefusal | Refusal> {
  const { input } = prepared;
  const access = await (prepared.details ? lockAnyVersion : lockEditable)(
    client,
    boardId,
  );
  if (access.status !== "ok") return access;
  const { placeId, workspaceId } = access;
  const hiddenIn = async ({ change }: typeof prepared) =>
    input.checksFiles && change
      ? findHiddenFile(client, placeId, change.newFiles)
      : undefined;
  let file = await hiddenIn(prepared);
  if (file) return { status: "unknown_file", file };

  const head = await lockHead(client, boardId);
  let write = prepared;
  const { revision, generation } = prepared.at;
  if (
    head.generation !== generation ||
    (head.revision !== revision &&
      (input.revision !== undefined || input.displaces))
  ) {
    const found = await read(client, actor, boardId, input);
    const again = "board" in found ? build(actor, found, input) : found;
    if (!isPrepared<Refusal>(again)) return again;
    write = again;
    file = await hiddenIn(write);
    if (file) return { status: "unknown_file", file };
  } else if (head.revision !== revision) {
    const { copy, result } = prepared;
    const since = await selectSince(client, boardId, prepared.at);
    copy.follow(since!.updates);
    if (input.checksFiles && prepared.change) {
      const { change } = prepared;
      file = await findHiddenReturn(client, boardId, placeId, copy, change);
      if (file) return { status: "unknown_file", file };
    }
    const reached = head.revision + (prepared.change ? 1 : 0);
    const change = prepared.change && {
      ...prepared.change,
      newFiles: copy.filesOf(prepared.change.ids),
    };
    write = {
      ...prepared,
      change,
      result: result && elementsOf(reached, copy),
    };
  }

  const { change, copy, details, report } = write;
  const board = { id: head.id, workspaceId };
  const now = await readBoard(client, boardId);
  const isRenamed =
    details !== undefined &&
    (details.name !== now.name ||
      details.background !== now.background ||
      details.gridSize !== now.gridSize ||
      details.gridEnabled !== now.gridEnabled);
  if (!change && !isRenamed) {
    return { status: "stored", revision: head.revision, report, board: now };
  }
  const reason = reasonBefore(actor, input);
  if (reason && write.displaced) {
    await saveVersion(client, boardId, write.displaced, reason);
  }
  const reached = change
    ? await insertChange(client, actor, board, change, () => copy.state())
    : head.revision;
  if (isRenamed) {
    await updateBoard(client, boardId, details);
    await saveSoon(client, actor, boardId);
  }
  if (write.result) await saveVersion(client, boardId, write.result, "agent");
  return {
    status: "stored",
    revision: reached,
    report,
    board: isRenamed
      ? await finish(client, workspaceId, placeId, boardId)
      : await readBoard(client, boardId),
  };
}
