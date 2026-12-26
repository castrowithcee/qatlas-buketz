import { query } from "@/lib/db";

/** Its own type, because a large place takes minutes and must not hold up other jobs. */
export const PLACE_PURGE_JOB = "places.purge";

/** Objects per transaction. Others wait for its locks, so it has to stay well below a second. */
const BATCH = 100;

/**
 * Deletes for good the places that have been in the trash for as long as their workspace keeps it, and
 * the personal areas whose owner has left for as long as it keeps those, with everything in them. For
 * the worker: it acts for no account, and to such a transaction the policies show nothing but these. It
 * can stop after every batch, app.purge_place and app.purge_area go on where they were. Both check
 * again whether the time is over.
 */
export async function purgePlaces(stopping: () => boolean): Promise<void> {
  const expired = await query<{ id: string; isArea: boolean }>(
    `SELECT place_id AS id, false AS "isArea", deleted_at AS since FROM trashed_place
      WHERE purge_started_at IS NOT NULL OR app.trash_until(workspace_id, deleted_at) <= now()
     UNION ALL
     SELECT area_id, true, left_at FROM personal_departure
      WHERE purge_started_at IS NOT NULL OR delete_at <= now()
      ORDER BY since`,
  );
  let failure: unknown;
  for (const { id, isArea } of expired.rows) {
    try {
      let more = true;
      while (more && !stopping()) {
        const { rows } = await query<{ more: boolean }>(
          `SELECT app.${isArea ? "purge_area" : "purge_place"}($1, $2) AS more`,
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
