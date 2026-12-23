import type { PoolClient } from "pg";
import { clientHasPlacePermission } from "@/lib/permissions";

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** SQL of the number of entries of the base_table "bt". */
export const ENTRY_COUNT_SQL = "app.base_entry_count(bt.id)";

export type Refused = { status: "not_found" | "forbidden" | "archived" };

/**
 * Locks the base for a change of its tables or fields, or tells why there is none. The lock orders these
 * changes, because a position is judged by other rows, and keeps the base from being archived
 * meanwhile. Adding rows that refer to the base does not wait for it.
 */
export async function lockBase(
  client: PoolClient,
  baseId: string,
): Promise<Refused | { status: "ok"; workspaceId: string }> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, "base", baseId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  if (!(await may("project.manage"))) return { status: "forbidden" };
  const { rows } = await client.query<{
    workspaceId: string;
    archived: boolean;
  }>(
    `SELECT workspace_id AS "workspaceId", archived_at IS NOT NULL AS archived
       FROM base WHERE id = $1 FOR NO KEY UPDATE`,
    [baseId],
  );
  const { workspaceId, archived } = rows[0]!;
  return archived ? { status: "archived" } : { status: "ok", workspaceId };
}
