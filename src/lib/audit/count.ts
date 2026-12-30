import { query } from "@/lib/db";

/** Left by a trigger for every entry of the audit log that deletes, moves or exports, unless Qatlas One itself did it. */
export const AUDIT_COUNT_JOB = "audit_log.count";

/** Counts what the same actor did around an entry and tells the owners when it is much. For the worker. */
export async function countAuditEntry(payload: unknown): Promise<void> {
  const { entryId } = payload as { entryId: string };
  await query("SELECT app.count_audit_entry($1)", [entryId]);
}
