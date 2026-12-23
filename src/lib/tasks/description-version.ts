import type { PoolClient } from "pg";
import { query } from "@/lib/db";
import { enqueueAfterChange } from "@/lib/jobs";

/**
 * Versions, history and webhooks tell of the description once for many small changes: when it rests
 * or has been changed for a while, at once for what an agent does, and before a new title.
 */

/** The job that saves a version of the description. Its payload only names the task. */
export const TASK_VERSION_JOB = "task_version";

const DELETE_BATCH = 100;

/** Lets the worker save what was changed. Call it with every change that is not saved at once. */
export const saveSoon = (client: PoolClient, taskId: string): Promise<void> =>
  enqueueAfterChange(
    client,
    TASK_VERSION_JOB,
    taskId,
    { taskId },
    { after: "5 minutes", latest: "30 minutes" },
  );

/**
 * Saves what no version has yet as one of its own, for who wrote it. Needs the right to edit and a
 * lock on the row of the task, and no other change may follow without one of the head. `tells` adds
 * the entry in the history; without it the caller has to. Call it before anything is recorded.
 */
export async function saveDescription(
  client: PoolClient,
  taskId: string,
  { tells }: { tells: boolean },
): Promise<void> {
  await client.query("SELECT app.save_task_description($1, $2)", [
    taskId,
    tells,
  ]);
  // Otherwise the next change would inherit the time of the first one that is saved now.
  await client.query(
    "DELETE FROM job WHERE type = $1 AND key = $2 AND status = 'queued'",
    [TASK_VERSION_JOB, taskId],
  );
}

/**
 * Saves a description that rests or has been changed for a while. It acts for no account, so it does
 * not matter whether the writers may still edit. One in the trash is left until it is restored.
 */
export async function saveRestingDescription(payload: unknown): Promise<void> {
  const { taskId } = payload as { taskId: string };
  // The changes of the workspace tell of the new entry in the history, after everything else.
  await query(
    "SELECT app.record_description_change($1) WHERE app.save_task_description($1, true)",
    [taskId],
  );
}

/** Removes the parts of the logs that no base needs and a version covers. */
export async function deleteCoveredDescriptions(): Promise<void> {
  let tasks: number;
  do {
    const { rows } = await query<{ tasks: number }>(
      "SELECT app.delete_covered_task_descriptions($1) AS tasks",
      [DELETE_BATCH],
    );
    tasks = rows[0]!.tasks;
  } while (tasks > 0);
}
