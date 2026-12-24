import { query } from "@/lib/db";

/** Its own type, because a large place takes minutes and must not hold up other jobs. */
export const PLACE_PURGE_JOB = "places.purge";

/** Objects per transaction. Others wait for its locks, so it has to stay well below a second. */
const BATCH = 100;

/**
 * Deletes for good the places that have been in the trash for as long as their workspace keeps it,
 * with everything in them. For the worker: it acts for no account, and to such a transaction the
 * policies show nothing but these places. It can stop after every batch, app.purge_place goes on
 * where it was.
 */
export async function purgeTrashedPlaces(
  stopping: () => boolean,
): Promise<void> {
  const expired = await query<{ id: string }>(
    `SELECT place_id AS id FROM trashed_place
      WHERE purge_started_at IS NOT NULL OR app.trash_until(workspace_id, deleted_at) <= now()
      ORDER BY deleted_at`,
  );
  let failure: unknown;
  for (const { id } of expired.rows) {
    try {
      let more = true;
      while (more && !stopping()) {
        const { rows } = await query<{ more: boolean }>(
          "SELECT app.purge_place($1, $2) AS more",
          [id, BATCH],
        );
        more = rows[0]!.more;
      }
    } catch (error) {
      // One place that cannot be deleted must not hold up the others.
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
