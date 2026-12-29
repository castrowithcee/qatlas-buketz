import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withSharedTransaction, withTransaction } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import { DELETE_RIGHT_STATE } from "@/lib/tokens/levels";
import { undoNextPart, UndoStopped } from "./history-undo-part";

/** An undo that is too large for one transaction, see history-undo.ts. Every part checks the rights of its actor anew. */

/** Its own type, because it can take minutes and must not hold up other jobs. */
export const BASE_UNDO_JOB = "bases.undo";

type UndoJob = { actor: Actor; undoId: string };

/** Then another job goes on, so that other undos get their turn. */
const RUN_MS = 60_000;

export async function enqueueUndo(
  client: PoolClient | undefined,
  { accountId, tokenId }: Actor,
  undoId: string,
): Promise<void> {
  const job: UndoJob = { actor: { accountId, tokenId }, undoId };
  await enqueue(BASE_UNDO_JOB, job, { client });
}

const endAs = (undoId: string, status: string, reason: string | null) =>
  withTransaction((client) =>
    client.query("SELECT app.end_base_undo($1, $2, $3)", [
      undoId,
      status,
      reason,
    ]),
  );

/** The job BASE_UNDO_JOB. */
export async function undoInParts(
  payload: unknown,
  lastAttempt: boolean,
  stopping: () => boolean,
): Promise<void> {
  const { actor, undoId } = payload as UndoJob;
  const end = Date.now() + RUN_MS;
  try {
    let more = true;
    while (more) {
      if (stopping() || Date.now() > end) {
        return await enqueueUndo(undefined, actor, undoId);
      }
      more = await withSharedTransaction(actor, (client) =>
        undoNextPart(client, actor, undoId),
      );
    }
  } catch (error) {
    // The token may not delete, so the undo stops where it would trash an entry.
    if ((error as { code?: unknown }).code === DELETE_RIGHT_STATE) {
      await endAs(undoId, "stopped", "forbidden");
      return;
    }
    if (error instanceof UndoStopped) {
      await endAs(undoId, "stopped", error.reason);
      return;
    }
    if (lastAttempt) await endAs(undoId, "failed", null);
    throw error;
  }
}
