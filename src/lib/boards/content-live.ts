import type { Actor } from "@/lib/auth/actor";
import { queryInTime, withActingAccount } from "@/lib/db";
import {
  insertChange,
  selectRevision,
  selectSince,
  type Position,
} from "./content-sql";
import {
  findHiddenFile,
  findHiddenReturn,
  lockEditable,
  lockHead,
} from "./content-write";
import { BOARD_FORMAT, type BoardCopy } from "./format";
import { selectSource, type BoardRefusal } from "./write";

/**
 * The content of a board that people have open, for the service `collab`, as src/lib/pages has it
 * for pages. Beyond the revision it names the generation: the document of a board may be written
 * anew, and Yjs drops a change of the old one without a word. All board IDs are checked by the caller.
 */

/** What the actor may do with an open board. Null when the actor does not see it. */
export function checkLiveBoardAccess(
  actor: Actor,
  boardId: string,
): Promise<"edit" | "view" | "newer_format" | null> {
  return withActingAccount(actor, async (client) => {
    const { status } = await selectSource(client, boardId);
    if (status === "not_found") return null;
    const { rows } = await client.query<{ format: number }>(
      `SELECT s.format FROM board_head h
         JOIN board_state s ON s.board_id = h.board_id AND s.revision = h.state_revision
          AND s.generation = h.generation
        WHERE h.board_id = $1`,
      [boardId],
    );
    if (rows[0] && rows[0].format > BOARD_FORMAT) return "newer_format";
    return status === "ok" ? "edit" : "view";
  });
}

export type LiveBoardConnection = {
  accountId: string;
  sessionId: string;
  boardId: string;
};
export type LiveBoardAccess = {
  isSignedIn: boolean;
  /** Null when there is no such board any more. */
  workspaceId: string | null;
  canView: boolean;
  canEdit: boolean;
  /** Who worked when, and with that the names of who has the board open. */
  canSeeHistory: boolean;
};

/**
 * Whether sessions still count and what their accounts may do with the boards now, in the order
 * asked. One query for all of them. Fails when the database does not answer in time.
 */
export async function checkLiveBoards(
  connections: LiveBoardConnection[],
): Promise<LiveBoardAccess[]> {
  const { rows } = await queryInTime<LiveBoardAccess>(
    `SELECT signed_in AS "isSignedIn", workspace_id AS "workspaceId",
            may_view AS "canView", may_edit AS "canEdit", may_history AS "canSeeHistory"
       FROM app.live_board_access($1::uuid[], $2::uuid[], $3::uuid[])`,
    [
      connections.map(({ sessionId }) => sessionId),
      connections.map(({ accountId }) => accountId),
      connections.map(({ boardId }) => boardId),
    ],
  );
  return rows;
}

export type LiveBoardAgentChange = {
  elements: string[];
  tokenName: string;
  /** Of the person the agent acts for, null for a deleted account. */
  accountName: string | null;
};

/**
 * What each agent has changed in the revisions after `after` up to `upTo`. With names, which the
 * caller only passes on to who may see the history.
 */
export async function readLiveBoardAgentChanges(
  boardId: string,
  after: number,
  upTo: number,
): Promise<LiveBoardAgentChange[]> {
  const { rows } = await queryInTime<LiveBoardAgentChange>(
    `SELECT elements, token_name AS "tokenName", account_name AS "accountName"
       FROM app.live_board_agent_changes($1::uuid, $2::integer, $3::integer)`,
    [boardId, after, upTo],
  );
  return rows;
}

/** To be applied as one: what is gone again by now must not reach anybody. */
export type LiveBoardContent = Position & { updates: Uint8Array[] };

/** The current content. Null when the actor does not see the board. */
export async function readLiveBoard(
  actor: Actor,
  boardId: string,
): Promise<LiveBoardContent | null> {
  const stored = await withActingAccount(actor, (client) =>
    selectRevision(client, boardId),
  );
  if (!stored) return null;
  const { revision, generation, updates } = stored;
  return { revision, generation, updates };
}

/**
 * What was stored after a position. With another generation it is the whole content for a new
 * document. Null when the actor does not see the board.
 */
export function readLiveBoardChanges(
  actor: Actor,
  boardId: string,
  since: Position,
): Promise<LiveBoardContent | null> {
  return withActingAccount(actor, (client) =>
    selectSince(client, boardId, since),
  );
}

export type StoreLiveBoardResult =
  | {
      status: "stored";
      revision: number;
      /** Everything stored after the given revision, the change included. To be applied as one. */
      updates: Uint8Array[];
    }
  /** The change builds on something that is not stored (yet). */
  | { status: "incomplete" }
  /** The document has been written anew. Read it again and make the change in that one. */
  | { status: "outdated_generation" }
  | BoardRefusal
  | { status: "invalid_change" | "board_too_large" }
  | { status: "unknown_file"; file: string };

/**
 * Stores Yjs changes of an open board as its next revision. `copy` holds the board at the given
 * position, and the changes were made in a document of that generation. Afterwards it holds what is stored, but only with the result "stored". After any other
 * one, or an error, it must not be used again.
 */
export async function storeLiveBoardChange(
  actor: Actor,
  boardId: string,
  copy: BoardCopy,
  at: Position,
  changes: Uint8Array[],
): Promise<StoreLiveBoardResult> {
  // In front of the lock, because it can take a moment.
  const joined = copy.join(...changes);
  if (joined.status !== "ok") return { status: joined.status };
  const { change } = joined;
  return withActingAccount(actor, async (client) => {
    const access = await lockEditable(client, boardId);
    if (access.status !== "ok") return { status: access.status };
    const { placeId, workspaceId } = access;
    const files = change?.newFiles ?? [];
    const file = await findHiddenFile(client, placeId, files);
    if (file) return { status: "unknown_file", file };
    const { id, revision, generation } = await lockHead(client, boardId);
    if (generation !== at.generation) return { status: "outdated_generation" };
    const missed =
      revision === at.revision
        ? []
        : (await selectSince(client, boardId, at))!.updates;
    copy.follow(missed);
    if (!change) return { status: "stored", revision, updates: missed };
    if (missed.length > 0) {
      const back = await findHiddenReturn(
        client,
        boardId,
        placeId,
        copy,
        change,
      );
      if (back) return { status: "unknown_file", file: back };
      change.newFiles = copy.filesOf(change.ids);
    }
    const board = { id, workspaceId };
    return {
      status: "stored",
      revision: await insertChange(client, actor, board, change, () =>
        copy.state(),
      ),
      updates: [...missed, change.update],
    };
  });
}
