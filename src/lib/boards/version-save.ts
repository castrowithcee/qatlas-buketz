import type { PoolClient } from "pg";
import { BOARD_VERSION_JOB } from "./content-sql";
import { BOARD_FORMAT, type BoardCopy } from "./format";
import type { BoardSaveReason } from "./rules";

/**
 * Saving a version of a board: its elements with name, background and grid and everybody who
 * contributed since the version before. The log of the changes may be deleted up to the revision
 * that a version holds.
 */

/** The elements of one revision as JSON. */
export type SavedElements = { revision: number; json: string };

export const elementsOf = (
  revision: number,
  board: Pick<BoardCopy, "all">,
): SavedElements => ({ revision, json: JSON.stringify(board.all()) });

/** Whether a version for the reason would hold anything new. False without the right to edit. */
export async function isVersionDue(
  client: PoolClient,
  boardId: string,
  revision: number,
  reason: BoardSaveReason,
): Promise<boolean> {
  const { rows } = await client.query<{ due: boolean }>(
    "SELECT app.board_version_is_due($1, $2, $3) AS due",
    [boardId, revision, reason],
  );
  return rows[0]!.due;
}

/**
 * Saves the elements as a version inside a transaction that writes. Only `requested` always adds one
 * and takes a name, the others return null when nothing is new. Needs the right to edit.
 *
 * Without the elements they are the current ones, if a version holds those already. If not, nothing
 * is saved and it is left to the job of the board.
 */
export async function saveVersion(
  client: PoolClient,
  boardId: string,
  saved: SavedElements | null,
  reason: BoardSaveReason,
  name: string | null = null,
): Promise<number | null> {
  const { rows } = await client.query<{ number: number | null }>(
    "SELECT app.save_board_version($1, $2, $3, $4::json, $5, $6) AS number",
    [
      boardId,
      saved?.revision ?? null,
      saved ? BOARD_FORMAT : null,
      saved?.json ?? null,
      reason,
      name,
    ],
  );
  const { number } = rows[0]!;
  if (number !== null) {
    // Otherwise the next change would inherit the time of the first one that is saved now.
    await client.query(
      `DELETE FROM job j USING board_head h
        WHERE h.board_id = $1 AND h.revision = h.covered_revision
          AND j.type = $2 AND j.key = h.board_id::text AND j.status = 'queued'`,
      [boardId, BOARD_VERSION_JOB],
    );
  }
  return number;
}
