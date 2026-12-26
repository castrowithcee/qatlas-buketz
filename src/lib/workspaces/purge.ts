import { query } from "@/lib/db";
import { enqueueUnlessPending } from "@/lib/jobs";

/** Its own type, because a large workspace takes minutes and must not hold up other jobs. */
export const WORKSPACE_PURGE_JOB = "workspaces.purge";

/** Rows per transaction. Others wait for its locks, so it has to stay well below a second. */
const BATCH = 500;

/**
 * Deletes for good the workspaces that no owner can take back any more, with everything in them. For the
 * worker: it acts for no account. It can stop after every batch, app.purge_workspace goes on where it was
 * and checks each time itself whether the time is over.
 */
export async function purgeWorkspaces(stopping: () => boolean): Promise<void> {
  const { rows } = await query<{ id: string }>(
    "SELECT id FROM app.workspaces_to_purge() AS w (id)",
  );
  let failure: unknown;
  for (const { id } of rows) {
    try {
      let more = true;
      while (more && !stopping()) {
        const { rows } = await query<{ more: boolean }>(
          "SELECT app.purge_workspace($1, $2) AS more",
          [id, BATCH],
        );
        more = rows[0]!.more;
      }
    } catch (error) {
      // One workspace that cannot be deleted must not hold up the others.
      failure ??= error;
    }
  }
  // Its files are only on the list app.file_removal yet.
  if (rows.length > 0) await enqueueUnlessPending("files.cleanup");
  if (failure) throw failure;
}
