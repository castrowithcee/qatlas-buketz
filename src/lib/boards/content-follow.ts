import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { readAuthEnv } from "@/lib/auth/config";
import { query, withActingAccount, withTransaction } from "@/lib/db";
import { recordLinkChanges, type ChangedEnd } from "@/lib/links/store";
import {
  insertCheckpoint,
  REWRITE_REST,
  rewriteSoon,
  selectRevision,
} from "./content-sql";
import { lockEditable, lockHead } from "./content-write";
import { namedBy, wordsOf } from "./derive";
import { BoardDocument } from "./format";
import { elementsOf, saveVersion } from "./version-save";
import { selectSource } from "./write";

/** What the worker does with the content of boards after it was written. */

function parseJob(payload: unknown): { boardId: string; actor: Actor } {
  const { boardId, accountId, tokenId } = payload as {
    boardId: string;
    accountId: string;
    tokenId: string | null;
  };
  return { boardId, actor: { accountId, tokenId: tokenId ?? undefined } };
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
const readAsWriter = (actor: Actor, boardId: string) =>
  withActingAccount(actor, async (client) =>
    (await selectSource(client, boardId)).status === "ok"
      ? selectRevision(client, boardId)
      : null,
  );

/**
 * Saves a version of a board that rests or has been changed for a while, acting as who wrote last. A
 * writer who may not edit it any more leaves it for the next change.
 */
export async function saveRestingBoard(payload: unknown): Promise<void> {
  const { boardId, actor } = parseJob(payload);
  const stored = await readAsWriter(actor, boardId);
  if (!stored) return;
  const { revision, updates } = stored;
  const saved = elementsOf(revision, BoardDocument.load(updates));
  await withActingAccount(actor, async (client) => {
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
 */
export async function rewriteGrownBoard(payload: unknown): Promise<void> {
  const { boardId, actor } = parseJob(payload);
  const stored = await readAsWriter(actor, boardId);
  if (!stored) return;
  const { revision, generation, updates } = stored;
  const board = BoardDocument.load(updates);
  const fresh = board.rewrite().state();
  const spare = Math.max(SPARE_BYTES, fresh.length / 2);
  if (board.state().length - fresh.length <= spare) return;
  await withActingAccount(actor, async (client) => {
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
      return rewriteSoon(client, actor, boardId);
    }
    await insertCheckpoint(
      client,
      { id: head.id, workspaceId: access.workspaceId },
      { revision, generation: generation + 1 },
      fresh,
    );
  });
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
