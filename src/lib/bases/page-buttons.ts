import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { getBaseEntry } from "./entries";
import type { BaseProtection } from "./rules";
import { PROTECTION, UUID } from "./shared";

/**
 * Buttons of a base on a page. A block names the field of the button and the entry that it is about, and pressing it is
 * pressing that button in the base, see lib/automations/buttons.ts.
 */

/** What a block with a button shows whoever reads the page. */
export type ShownButton = {
  base: {
    id: string;
    workspaceId: string;
    name: string;
    protection: BaseProtection;
  };
  /** Null when the field is gone or no button. */
  tableId: string | null;
  /** Null when it is gone. */
  entry: { id: string; name: string | null } | null;
  /** Whether its rule does something now. */
  usable: boolean;
  canPress: boolean;
};

/** It gives no access: null when the actor does not see the base, whether it exists or not. */
export async function resolveShownButton(
  actor: Actor,
  named: { baseId: string; fieldId: string; entryId: string },
): Promise<ShownButton | null> {
  const { baseId, fieldId, entryId } = named;
  if (!UUID.test(baseId)) return null;
  const found = await withActingAccount(actor, async (client) => {
    const bases = await client.query<
      ShownButton["base"] & { canPress: boolean }
    >(
      `SELECT b.id, b.workspace_id AS "workspaceId", b.name, ${PROTECTION} AS protection,
              b.archived_at IS NULL AND app.base_refusal(b.id) IS NULL
                AND app.has_place_permission(b.id, 'project.edit') AS "canPress"
         FROM base b WHERE b.id = $1`,
      [baseId],
    );
    const row = bases.rows[0];
    if (!row) return null;
    const { canPress, ...base } = row;
    const fields = UUID.test(fieldId)
      ? await client.query<{ tableId: string; usable: boolean }>(
          `SELECT table_id AS "tableId", app.is_base_button_usable(id) AS usable
             FROM base_field WHERE id = $1 AND base_id = $2 AND type = 'button'`,
          [fieldId, baseId],
        )
      : null;
    const { tableId = null, usable = false } = fields?.rows[0] ?? {};
    return { base, canPress, tableId, usable };
  });
  if (!found) return null;
  const entry =
    found.tableId &&
    (await getBaseEntry(actor, found.base.id, found.tableId, entryId));
  return {
    ...found,
    entry: entry ? { id: entry.id, name: entry.name } : null,
  };
}

/** The buttons of a base, of all tables in their order. */
export type BaseButton = {
  fieldId: string;
  label: string;
  tableId: string;
  tableName: string;
  /** Whether a rule does something for it now. */
  usable: boolean;
};

/** Null when the actor does not see the base. */
export async function listBaseButtons(
  actor: Actor,
  baseId: string,
): Promise<BaseButton[] | null> {
  if (!UUID.test(baseId)) return null;
  return withActingAccount(actor, async (client) => {
    const base = await client.query("SELECT 1 FROM base WHERE id = $1", [
      baseId,
    ]);
    if (!base.rowCount) return null;
    const { rows } = await client.query<BaseButton>(
      `SELECT f.id AS "fieldId", b.label, t.id AS "tableId", t.name AS "tableName",
              app.is_base_button_usable(f.id) AS usable
         FROM base_field f JOIN base_button b ON b.field_id = f.id JOIN base_table t ON t.id = f.table_id
        WHERE f.base_id = $1 AND f.type = 'button'
        ORDER BY t.position, t.id, f.position, f.id`,
      [baseId],
    );
    return rows;
  });
}
