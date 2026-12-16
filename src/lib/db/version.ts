import type { PoolClient } from "pg";

export type VersionConflict = {
  status: "version_conflict";
  currentVersion: number;
};

/**
 * Call before changing or deleting a row, in the same transaction and after the permission check:
 * locks the row and compares its version with the one the change is based on. Null means go ahead.
 * The trigger app.count_version raises the version, the operation does not. The table name is
 * part of the SQL text and must be a constant.
 */
export async function lockVersion(
  client: Pick<PoolClient, "query">,
  table: string,
  id: string,
  expected: number,
): Promise<VersionConflict | null> {
  const result = await client.query<{ version: number }>(
    `SELECT version FROM ${table} WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = result.rows[0];
  if (!row) throw new Error("The row to change does not exist");
  return row.version === expected
    ? null
    : { status: "version_conflict", currentVersion: row.version };
}
