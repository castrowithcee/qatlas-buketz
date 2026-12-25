import type { PoolClient } from "pg";
import { clientHasPlacePermission } from "@/lib/permissions";
import { UUID } from "./entry";

export { UUID };

/** An entry with the table and base it is asked for in. In any other it does not exist. */
export type BaseEntryRef = { baseId: string; tableId: string; entryId: string };

/** The workspace of the entry; null when it does not exist there for the actor. */
export async function findEntry(
  client: PoolClient,
  { baseId, tableId, entryId }: BaseEntryRef,
): Promise<string | null> {
  if (![baseId, tableId, entryId].every((id) => UUID.test(id))) return null;
  const { rows } = await client.query<{ workspaceId: string }>(
    `SELECT workspace_id AS "workspaceId" FROM base_entry
      WHERE id = $1 AND table_id = $2 AND base_id = $3 AND app.sees_base_entry(id)`,
    [entryId, tableId, baseId],
  );
  return rows[0]?.workspaceId ?? null;
}

/** SQL of the number of entries of the base_table "bt". */
export const ENTRY_COUNT_SQL = "app.base_entry_count(bt.id)";

export type Refused = { status: "not_found" | "forbidden" | "archived" };

/**
 * Locks the base for a change of its tables or fields, or tells why there is none. The lock orders these
 * changes, because a position is judged by other rows, and keeps the base from being archived
 * meanwhile. Adding rows that refer to the base does not wait for it. FOR SHARE only keeps others from such
 * a change: whoever writes entries goes on.
 */
export async function lockBase(
  client: PoolClient,
  baseId: string,
  strength: "FOR NO KEY UPDATE" | "FOR SHARE" = "FOR NO KEY UPDATE",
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
       FROM base WHERE id = $1 ${strength}`,
    [baseId],
  );
  const { workspaceId, archived } = rows[0]!;
  return archived ? { status: "archived" } : { status: "ok", workspaceId };
}
