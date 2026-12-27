import { query } from "@/lib/db";

/** Contents, then entries, per transaction. */
const BATCH = 500;

/**
 * Deletes the lines of the audit log that are older than their workspace keeps them. For the worker: it acts for no
 * account. It can stop after every batch and goes on where it was.
 */
export async function purgeAuditLog(stopping: () => boolean): Promise<void> {
  let more = true;
  while (more && !stopping()) {
    const { rows } = await query<{ more: boolean }>(
      "SELECT app.purge_audit_log($1) AS more",
      [BATCH],
    );
    more = rows[0]!.more;
  }
}
