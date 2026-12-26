import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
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

export type LockRefused = { status: "not_found" | "forbidden" | "archived" };

/** Its protection keeps the actor from changing the base or another one that the change concerns. */
export type Protected = { status: "locked" } | { status: "restricted" };
export type Refused = LockRefused | Protected;

const PROTECTED: Partial<Record<string, Protected>> = {
  base_locked: { status: "locked" },
  base_restricted: { status: "restricted" },
};

/** What the database refused because of the protection of a base, see app.check_base_writable. */
export function protectionOf(error: unknown): Protected | null {
  const { constraint } = (error ?? {}) as { constraint?: string };
  return (constraint && PROTECTED[constraint]) || null;
}

/** Turns that into an answer. Around the whole transaction, which has ended by then. */
export async function unlessProtected<T>(
  work: Promise<T>,
): Promise<T | Protected> {
  try {
    return await work;
  } catch (error) {
    const refused = protectionOf(error);
    if (refused) return refused;
    throw error;
  }
}

/** SQL of the protection of the base "b". */
export const PROTECTION =
  "CASE WHEN b.restricted THEN 'restricted' ELSE b.protection END";

/** withActingAccount for whatever changes a base. */
export const changingBase = <T>(
  actor: Actor,
  change: (client: PoolClient) => Promise<T>,
): Promise<T | Protected> => unlessProtected(withActingAccount(actor, change));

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
): Promise<LockRefused | { status: "ok"; workspaceId: string }> {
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

/** lockBase for a change that the protection of the base refuses. Only within changingBase. */
export async function lockWritableBase(
  client: PoolClient,
  baseId: string,
): ReturnType<typeof lockBase> {
  const base = await lockBase(client, baseId);
  if (base.status === "ok") {
    await client.query("SELECT app.check_base_writable($1)", [baseId]);
  }
  return base;
}
