import { query } from "@/lib/db";
import { enqueue } from "@/lib/jobs";
import { errorFields, log } from "@/lib/log";
import { compactDescription } from "@/lib/pages/collab";

/** The job that keeps the logs of the descriptions short. Its payload names the task to go on after. */
export const DESCRIPTION_CLEANUP_JOB = "task_descriptions.cleanup";

const BATCH = 100;
/** Far below the time after which a running job counts as abandoned. */
const MAX_MS = 60_000;

/**
 * Removes the parts of the logs that no base needs and a version covers. A checkpoint takes their
 * place, made in front of any lock. A task that fails is left for the next hour: the rest goes on
 * after it, in further jobs, so that others get their turn in between.
 */
export async function deleteCoveredDescriptions(
  payload: unknown,
): Promise<void> {
  const { after = null } = payload as { after?: string | null };
  const { rows } = await query<{ taskId: string; revision: number }>(
    `SELECT task_id AS "taskId", revision FROM app.covered_task_descriptions($1, $2)`,
    [after, BATCH],
  );
  const end = Date.now() + MAX_MS;
  let done = 0;
  while (done < rows.length && Date.now() < end) {
    const { taskId, revision } = rows[done]!;
    try {
      await deleteUpTo(taskId, revision);
    } catch (error) {
      log("error", "description cleanup failed", {
        taskId,
        ...errorFields(error),
      });
    }
    done += 1;
  }
  if (done > 0 && (done < rows.length || rows.length === BATCH)) {
    await enqueue(DESCRIPTION_CLEANUP_JOB, { after: rows[done - 1]!.taskId });
  }
}

async function deleteUpTo(taskId: string, revision: number): Promise<void> {
  const { rows } = await query<{ updates: Uint8Array[] | null }>(
    "SELECT app.task_description_updates($1, $2) AS updates",
    [taskId, revision],
  );
  const { updates } = rows[0]!;
  let state: Uint8Array | null = null;
  // Null when there is a checkpoint already.
  if (updates) {
    const result = await compactDescription(updates);
    if (!result.ok) throw new Error("The stored description cannot be read");
    ({ state } = result);
  }
  await query("SELECT app.delete_covered_task_description($1, $2, $3)", [
    taskId,
    revision,
    state,
  ]);
}
