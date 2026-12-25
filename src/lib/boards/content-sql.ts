import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { enqueueAfterChange } from "@/lib/jobs";
import { BOARD_FORMAT, BoardStateError, type BoardLook } from "./format";

/** How the content of a board is stored: a log of changes with checkpoints, see app.board_head. */

/** A new checkpoint is due when the log since the last one is larger than that, and than this. */
export const CHECKPOINT_BYTES = 256 * 1024;

/** The job that follows the content, see followBoardContent. Its payload names the board and who changed it last. */
export const BOARD_CONTENT_JOB = "board_content";
/** The job that saves a version of a board once it rests. */
export const BOARD_VERSION_JOB = "board_version";
/** The job that writes the document of a board anew once it rests, see rewriteGrownBoard. */
export const BOARD_REWRITE_JOB = "board_rewrite";
/** So long nobody may have changed a board before its document is written anew. */
export const REWRITE_REST = "1 hour";

/** Null for a guest, who acts for no account. Then the worker does it for none. */
export type Writer = Actor | null;
const jobOf = (writer: Writer, boardId: string) => ({
  boardId,
  accountId: writer?.accountId ?? null,
  tokenId: writer?.tokenId ?? null,
});

/** Lets the worker bring what follows from the content up to date. */
export const followSoon = (
  client: PoolClient,
  writer: Writer,
  boardId: string,
): Promise<void> =>
  enqueueAfterChange(
    client,
    BOARD_CONTENT_JOB,
    boardId,
    jobOf(writer, boardId),
  );

/** Lets the worker save a version of what was changed. */
export const saveSoon = (
  client: PoolClient,
  writer: Writer,
  boardId: string,
): Promise<void> =>
  enqueueAfterChange(
    client,
    BOARD_VERSION_JOB,
    boardId,
    jobOf(writer, boardId),
    {
      after: "5 minutes",
      latest: "30 minutes",
    },
  );

export const rewriteSoon = (
  client: PoolClient,
  writer: Writer,
  boardId: string,
): Promise<void> =>
  enqueueAfterChange(
    client,
    BOARD_REWRITE_JOB,
    boardId,
    jobOf(writer, boardId),
    {
      after: REWRITE_REST,
      latest: REWRITE_REST,
    },
  );

/** Where the document of a board stands. A revision keeps its content over all generations. */
export type Position = { revision: number; generation: number };

export type StoredBoard = Position & {
  placeId: string;
  name: string;
  look: BoardLook;
  /** The revision the board has now. */
  current: number;
  /** The checkpoint and every change after it. */
  updates: Uint8Array[];
  /** Whether a change may be based on it: the current one, any other for a day after its successor. */
  isBase: boolean;
};

/** Columns of a row `t` that make a BoardLook. */
export const lookSql = (t: string) =>
  `json_build_object('background', ${t}.background, 'gridSize', ${t}.grid_size, 'gridEnabled', ${t}.grid_enabled)`;

/** A checkpoint and every change after it, as far as they are still there. */
export type StoredUpdates = {
  stateRevision: number | null;
  format: number;
  state: Uint8Array;
  changes: Uint8Array[];
};

/** What a revision consists of, null when a part of it is gone. */
export function updatesOf(
  revision: number,
  { stateRevision, format, state, changes }: StoredUpdates,
): Uint8Array[] | null {
  if (format > BOARD_FORMAT) throw new BoardStateError("newer_format");
  return stateRevision !== null && changes.length === revision - stateRevision
    ? [state, ...changes]
    : null;
}

/**
 * A revision of the content, the current one without a number. Null when the actor does not see the
 * board. One statement and thereby one snapshot. Only who may edit sees older revisions. Throws a
 * BoardStateError when the current one is not complete.
 */
export async function selectRevision(
  client: PoolClient,
  boardId: string,
  revision?: number,
): Promise<StoredBoard | null> {
  const { rows } = await client.query<
    Omit<StoredBoard, "updates"> & StoredUpdates
  >(
    `SELECT b.place_id AS "placeId", b.name, ${lookSql("b")} AS look,
            h.revision AS current, t.revision, s.generation,
            t.revision = h.revision OR COALESCE(
              (SELECT c.created_at > now() - interval '24 hours' FROM board_change c
                WHERE c.board_id = b.id AND c.revision = t.revision + 1), false) AS "isBase",
            s.revision AS "stateRevision", s.format, s.state,
            ARRAY(SELECT c.yjs_update FROM board_change c
                   WHERE c.board_id = b.id AND c.revision > s.revision AND c.revision <= t.revision
                   ORDER BY c.revision) AS changes
       FROM board b
       JOIN board_head h ON h.board_id = b.id
      CROSS JOIN LATERAL (SELECT COALESCE($2::integer, h.revision) AS revision) t
       LEFT JOIN LATERAL (
         SELECT x.revision, x.generation, x.format, x.state FROM board_state x
          WHERE x.board_id = b.id AND x.revision <= t.revision
          ORDER BY x.revision DESC, x.generation DESC LIMIT 1) s ON true
      WHERE b.id = $1`,
    [boardId, revision ?? null],
  );
  if (!rows[0]) return null;
  const { stateRevision, format, state, changes, ...board } = rows[0];
  const stored = { stateRevision, format, state, changes };
  const updates = updatesOf(board.revision, stored);
  if (updates) return { ...board, updates };
  if (board.revision === board.current) throw new BoardStateError();
  return { ...board, updates: [], isBase: false };
}

/** Whether these are all changes between the two positions, in one document. */
export const reaches = (
  now: Position & { updates: Uint8Array[] },
  since: Position,
): boolean =>
  now.generation === since.generation &&
  now.updates.length === now.revision - since.revision;

/**
 * What was stored after a position: every change since then, or the whole current state where the
 * document has been written anew or the actor does not see all changes any more. Null when the actor
 * does not see the board.
 */
export async function selectSince(
  client: PoolClient,
  boardId: string,
  since: Position,
): Promise<(Position & { updates: Uint8Array[] }) | null> {
  const { rows } = await client.query<Position & { updates: Uint8Array[] }>(
    `SELECT h.revision, h.generation,
            ARRAY(SELECT c.yjs_update FROM board_change c
                   WHERE c.board_id = h.board_id AND c.revision > $2 ORDER BY c.revision) AS updates
       FROM board_head h WHERE h.board_id = $1`,
    [boardId, since.revision],
  );
  const now = rows[0];
  if (!now || reaches(now, since)) return now ?? null;
  const stored = await selectRevision(client, boardId);
  if (!stored) return null;
  const { revision, generation, updates } = stored;
  return { revision, generation, updates };
}

export type BoardRow = { id: string; workspaceId: string };

/**
 * The board has a checkpoint of this position from now on, its current revision. Needs the lock of
 * its head.
 */
export async function insertCheckpoint(
  client: PoolClient,
  board: BoardRow,
  { revision, generation }: Position,
  state: Uint8Array,
): Promise<void> {
  await client.query(
    `INSERT INTO board_state (board_id, workspace_id, revision, generation, format, state)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [board.id, board.workspaceId, revision, generation, BOARD_FORMAT, state],
  );
  await client.query(
    `UPDATE board_head SET state_revision = $2, generation = $3, state_bytes = $4, log_bytes = 0
      WHERE board_id = $1`,
    [board.id, revision, generation, state.length],
  );
}

/**
 * Adds a change with its actor as the next revision and returns that. Needs the lock of the head.
 * The state is only asked for when a checkpoint is due.
 */
export async function insertChange(
  client: PoolClient,
  actor: Actor,
  board: BoardRow,
  change: {
    update: Uint8Array;
    ids: string[];
    /** All that it can have brought back, others may have removed one meanwhile. */
    newFiles: string[];
  },
  stateAfter: () => Uint8Array,
): Promise<number> {
  const { rows } = await client.query<
    Position & { isDue: boolean; hasGuestLinks: boolean }
  >(
    `UPDATE board_head SET revision = revision + 1, log_bytes = log_bytes + $2
      WHERE board_id = $1
      RETURNING revision, generation, log_bytes > GREATEST(state_bytes, $3) AS "isDue",
                app.has_board_guest_links(board_id) AS "hasGuestLinks"`,
    [board.id, change.update.length, CHECKPOINT_BYTES],
  );
  const { isDue, hasGuestLinks, ...position } = rows[0]!;
  await client.query(
    `INSERT INTO board_change
       (board_id, workspace_id, revision, yjs_update, elements, created_by, created_by_token)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      board.id,
      board.workspaceId,
      position.revision,
      change.update,
      change.ids,
      actor.accountId,
      actor.tokenId ?? null,
    ],
  );
  if (isDue) {
    await insertCheckpoint(client, board, position, stateAfter());
  }
  if (isDue || hasGuestLinks) await rewriteSoon(client, actor, board.id);
  if (change.newFiles.length > 0) {
    // If they go again, it is not the doing of a guest who has removed them before.
    await client.query("SELECT app.board_shows_files($1, $2::uuid[])", [
      board.id,
      change.newFiles,
    ]);
  }
  // Instead of recordChange, which would lock the changes of the whole workspace each time.
  await followSoon(client, actor, board.id);
  await saveSoon(client, actor, board.id);
  return position.revision;
}
