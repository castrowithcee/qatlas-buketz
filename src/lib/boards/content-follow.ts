import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { recordLinkChanges, type ChangedEnd } from "@/lib/links/store";
import {
  insertCheckpoint,
  REWRITE_REST,
  rewriteSoon,
  selectRevision,
  type Writer,
} from "./content-sql";
import { lockEditable, lockHead } from "./content-write";
import { namedBy, wordsOf } from "./derive";
import { BOARD_FORMAT, BoardDocument } from "./format";
import { elementsOf, saveVersion } from "./version-save";
import { selectSource } from "./write";

/** What the worker does with the content of boards after it was written. */

function parseJob(payload: unknown): { boardId: string; writer: Writer } {
  const { boardId, accountId, tokenId } = payload as {
    boardId: string;
    accountId: string | null;
    tokenId: string | null;
  };
  const writer = accountId
    ? { accountId, tokenId: tokenId ?? undefined }
    : null;
  return { boardId, writer };
}

/**
 * Without an account, which sees nothing but this board: what others see has to follow even when who
 * wrote last may not edit it any more. See app.followed_board.
 */
const following = <T>(
  boardId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> =>
  withTransaction(async (client) => {
    await client.query("SELECT set_config('buketz.followed_board', $1, true)", [
      boardId,
    ]);
    return fn(client);
  });

/**
 * Brings the search, the links and the usages of files up to the current content, and then tells the
 * changes of the workspace about the board. Both steps may be repeated, and do nothing for a board
 * that is gone or in the trash.
 */
export async function followBoardContent(payload: unknown): Promise<void> {
  const { boardId } = payload as { boardId: string };
  const stored = await following(boardId, (client) =>
    selectRevision(client, boardId),
  );
  if (stored) {
    const elements = BoardDocument.load(stored.updates).all();
    const named = namedBy(elements, readAuthEnv().publicUrl);
    const words = wordsOf(elements);
    await following(boardId, async (client) => {
      const { rows } = await client.query<ChangedEnd>(
        `SELECT end_kind AS kind, end_id AS id
           FROM app.follow_board_content($1, $2, $3, $4, $5, $6)`,
        [
          boardId,
          stored.current,
          words,
          named.map(({ element }) => element),
          named.map(({ kind }) => kind),
          named.map(({ id }) => id),
        ],
      );
      await recordLinkChanges(client, rows, boardId);
    });
  }
  await query("SELECT app.record_board_change($1)", [boardId]);
}

/** The current content as who wrote last. Null when that one may not edit it any more. */
const readAsWriter = (writer: Writer, boardId: string) =>
  writer
    ? withActingAccount(writer, async (client) =>
        (await selectSource(client, boardId)).status === "ok"
          ? selectRevision(client, boardId)
          : null,
      )
    : following(boardId, (client) => selectRevision(client, boardId));

/**
 * Saves a version of a board that rests or has been changed for a while, acting as who wrote last. A
 * writer who may not edit it any more leaves it for the next change.
 */
export async function saveRestingBoard(payload: unknown): Promise<void> {
  const { boardId, writer } = parseJob(payload);
  const stored = await readAsWriter(writer, boardId);
  if (!stored) return;
  const { revision, updates } = stored;
  const saved = elementsOf(revision, BoardDocument.load(updates));
  if (!writer) {
    await following(boardId, (client) =>
      saveVersion(client, boardId, saved, "automatic"),
    );
    return;
  }
  await withActingAccount(writer, async (client) => {
    const access = await lockEditable(client, boardId);
    if (access.status !== "ok") return;
    await saveVersion(client, boardId, saved, "automatic");
  });
}

/** What a document may be larger than a fresh one, about 6,000 moves of an element. */
const SPARE_BYTES = 128 * 1024;

/**
 * Writes the document of a board anew when it has grown well beyond what is in it and nobody has
 * changed it for a while. An open document holds on to every step ever made. Whoever still has the
 * old one learns by its generation that its changes do not fit any more.
 *
 * With links for guests a value that was replaced is reason enough. Then no account has to be able to
 * edit the board any more.
 */
export async function rewriteGrownBoard(payload: unknown): Promise<void> {
  const { boardId, writer: lastWriter } = parseJob(payload);
  const links = await query<{ exist: boolean }>(
    "SELECT app.has_board_guest_links($1) AS exist",
    [boardId],
  );
  const hasGuestLinks = links.rows[0]!.exist;
  const writer = hasGuestLinks ? null : lastWriter;
  const stored = await readAsWriter(writer, boardId);
  if (!stored) return;
  const { revision, generation, updates } = stored;
  const board = BoardDocument.load(updates);
  const fresh = board.rewrite().state();
  const spare = Math.max(SPARE_BYTES, fresh.length / 2);
  const isGrown = board.state().length - fresh.length > spare;
  if (!isGrown && !(hasGuestLinks && board.hasCoveredValues())) return;
  if (!writer) {
    await withTransaction(async (client) => {
      const { rows } = await client.query<{ done: boolean }>(
        "SELECT app.rewrite_board($1, $2, $3, $4, $5, $6) AS done",
        [boardId, revision, generation, REWRITE_REST, BOARD_FORMAT, fresh],
      );
      if (!rows[0]!.done) await rewriteSoon(client, writer, boardId);
    });
    return;
  }
  await withActingAccount(writer, async (client) => {
    const access = await lockEditable(client, boardId);
    if (access.status !== "ok") return;
    const head = await lockHead(client, boardId);
    const { rows } = await client.query<{ rests: boolean }>(
      `SELECT NOT EXISTS (SELECT 1 FROM board_change
                           WHERE board_id = $1 AND created_at > now() - $2::interval) AS rests`,
      [boardId, REWRITE_REST],
    );
    if (head.generation !== generation) return;
    if (head.revision !== revision || !rows[0]!.rests) {
      return rewriteSoon(client, writer, boardId);
    }
    await insertCheckpoint(
      client,
      { id: head.id, workspaceId: access.workspaceId },
      { revision, generation: generation + 1 },
      fresh,
    );
  });
}

/**
 * The same at once, for who lets guests in, within the transaction that does: nobody who comes through
 * the link gets to read what was replaced before. Whoever has the board open goes on in the new
 * document. Takes the lock of the head, so only after the one of the link.
 */
export async function rewriteForGuests(
  client: PoolClient,
  boardId: string,
): Promise<void> {
  await client.query("SELECT app.hold_board_for_guests($1)", [boardId]);
  const stored = await selectRevision(client, boardId);
  const { revision, generation, updates } = stored!;
  const board = BoardDocument.load(updates);
  if (!board.hasCoveredValues()) return;
  await client.query(
    "SELECT app.rewrite_board_for_guests($1, $2, $3, $4, $5)",
    [boardId, revision, generation, BOARD_FORMAT, board.rewrite().state()],
  );
}

const DELETE_BATCH = 1_000;

/** Removes the parts of the logs that no base needs and a version covers. */
export async function deleteCoveredBoardHistory(): Promise<void> {
  let deleted: number;
  do {
    const { rows } = await query<{ deleted: number }>(
      "SELECT app.delete_covered_board_history($1) AS deleted",
      [DELETE_BATCH],
    );
    deleted = rows[0]!.deleted;
  } while (deleted > 0);
}
