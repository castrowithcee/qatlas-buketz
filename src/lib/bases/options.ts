import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  normalizeEntryName,
  rotatingColor,
  type Color,
} from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { isOptionIcon } from "@/lib/fields/new-options";
import { hasOptions } from "@/lib/fields/value";
import { knownSymbol } from "@/lib/symbols/library";
import { recordChange, recordChanges } from "@/lib/sync";
import { seesTable, selectBaseField } from "./fields";
import { isInKeptFormula, outdateFormulas } from "./formula-store";
import { changingBase, lockWritableBase, UUID, type Refused } from "./shared";

/**
 * The options of a select field of a table, in their order. They are deactivated, never removed,
 * so values stay readable. Rights as for the fields.
 */

export type BaseFieldOption = {
  id: string;
  name: string;
  color: Color;
  /** A name of the symbol library, null without one. */
  icon: string | null;
  active: boolean;
  version: number;
};

const COLUMNS = "o.id, o.name, o.color, o.icon, o.active, o.version";

async function selectOption(
  client: PoolClient,
  fieldId: string,
  optionId: string,
): Promise<BaseFieldOption | null> {
  if (!UUID.test(optionId)) return null;
  const { rows } = await client.query<BaseFieldOption>(
    `SELECT ${COLUMNS} FROM base_field_option o WHERE o.field_id = $1 AND o.id = $2`,
    [fieldId, optionId],
  );
  return rows[0] ?? null;
}

export type BaseFieldOptionCursor = { position: string; id: string };
export type BaseFieldOptionPage = {
  items: BaseFieldOption[];
  /** Where the next page starts; null on the last page. */
  next: BaseFieldOptionCursor | null;
};

/** One page of the options, inactive ones included. Null when the actor has no such field. */
export function listBaseFieldOptions(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  input: { limit: number; after: BaseFieldOptionCursor | null },
): Promise<BaseFieldOptionPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    if (!(await selectBaseField(client, tableId, fieldId))) return null;
    const { rows } = await client.query<BaseFieldOption & { position: string }>(
      `SELECT ${COLUMNS}, o.position::text AS position FROM base_field_option o
        WHERE o.field_id = $1
          AND ($2::numeric IS NULL OR (o.position, o.id) > ($2::numeric, $3::uuid))
        ORDER BY o.position, o.id LIMIT $4`,
      [
        fieldId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(({ id, name, color, icon, active, version }) => ({
        id,
        name,
        color,
        icon,
        active,
        version,
      })),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

/** Locks the base for a change of the options of a field, or tells why there is none. */
async function lockField(
  client: PoolClient,
  baseId: string,
  tableId: string,
  fieldId: string,
) {
  const base = await lockWritableBase(client, baseId);
  if (base.status !== "ok") return base;
  const field = (await seesTable(client, baseId, tableId))
    ? await selectBaseField(client, tableId, fieldId)
    : null;
  if (!field) return { status: "not_found" as const };
  return { status: "ok" as const, workspaceId: base.workspaceId, field };
}

const recordOption = (
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  option: BaseFieldOption,
) =>
  recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: "base_field_option",
    objectId: option.id,
    kind: "upsert",
    version: option.version,
  });

export type CreateBaseFieldOptionResult =
  | { status: "created"; option: BaseFieldOption }
  | { status: "invalid_name" | "invalid_icon" | "no_options" }
  | Refused;

/** Adds an active option at the end. Without a color it gets one in turn. */
export async function createBaseFieldOption(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  input: { name: string; color?: Color; icon?: string | null },
): Promise<CreateBaseFieldOptionResult> {
  const name = normalizeEntryName(input.name);
  if (name === null) return { status: "invalid_name" };
  if (!isOptionIcon(input.icon)) return { status: "invalid_icon" };
  return changingBase<CreateBaseFieldOptionResult>(actor, async (client) => {
    const locked = await lockField(client, baseId, tableId, fieldId);
    if (locked.status !== "ok") return locked;
    const { workspaceId, field } = locked;
    if (!hasOptions(field.type)) return { status: "no_options" };
    const id = randomUUID();
    const color =
      input.color ??
      rotatingColor(
        (
          await client.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM base_field_option WHERE field_id = $1",
            [field.id],
          )
        ).rows[0]!.count,
      );
    await client.query(
      `INSERT INTO base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, icon, position)
         SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6::text, $7::text, $8::text,
                COALESCE(max(position), 0) + 1
           FROM base_field_option WHERE field_id = $5`,
      [
        ...[id, workspaceId, baseId, tableId, field.id, name],
        ...[color, input.icon ?? null],
      ],
    );
    const option = (await selectOption(client, field.id, id))!;
    await recordOption(client, workspaceId, baseId, option);
    return { status: "created", option };
  });
}

/**
 * Adds the options of a new field at once, in their order, and returns their ids. The caller has made the field in this
 * transaction and has checked the names.
 */
export async function insertBaseFieldOptions(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  { id, tableId }: { id: string; tableId: string },
  options: (Pick<BaseFieldOption, "name" | "color" | "active"> & {
    icon?: string | null;
  })[],
): Promise<string[]> {
  const ids = options.map(() => randomUUID() as string);
  await client.query(
    `INSERT INTO base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, active, icon, position)
     SELECT u.id, $1, $2, $3, $4, u.name, u.color, u.active, u.icon, u.n
       FROM unnest($5::uuid[], $6::text[], $7::text[], $8::boolean[], $9::text[])
              WITH ORDINALITY AS u (id, name, color, active, icon, n)`,
    [
      ...[workspaceId, baseId, tableId, id, ids],
      ...[options.map(({ name }) => name), options.map(({ color }) => color)],
      options.map(({ active }) => active),
      // A name that the library no longer has counts as none.
      options.map(({ icon }) => knownSymbol(icon ?? null)),
    ],
  );
  await recordChanges(
    client,
    {
      ...{ workspaceId, projectId: baseId },
      ...{ objectType: "base_field_option", kind: "upsert" },
    },
    ids.map((id) => ({ id, version: 1 })),
  );
  return ids;
}

export type ChangeBaseFieldOptionResult =
  | { status: "changed"; option: BaseFieldOption }
  /** no_options: it is one of an earlier type, which stays as it is. */
  | { status: "invalid_name" | "invalid_icon" | "invalid_after" | "no_options" }
  | Refused
  | VersionConflict;

/** Renames, recolors, sets the icon (null: none), moves behind another option (null: to the front), (de)activates. */
export async function changeBaseFieldOption(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  optionId: string,
  change: {
    version: number;
    name?: string;
    color?: Color;
    icon?: string | null;
    active?: boolean;
    after?: string | null;
  },
): Promise<ChangeBaseFieldOptionResult> {
  const name =
    change.name === undefined ? undefined : normalizeEntryName(change.name);
  if (name === null) return { status: "invalid_name" };
  if (!isOptionIcon(change.icon)) return { status: "invalid_icon" };
  return changingBase<ChangeBaseFieldOptionResult>(actor, async (client) => {
    const locked = await lockField(client, baseId, tableId, fieldId);
    if (locked.status !== "ok") return locked;
    const { workspaceId, field } = locked;
    const before = await selectOption(client, field.id, optionId);
    if (!before) return { status: "not_found" };
    if (!hasOptions(field.type)) return { status: "no_options" };
    const conflict = await lockVersion(
      client,
      "base_field_option",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    let position: string | null = null;
    if (change.after !== undefined) {
      position = await positionBehind(
        client,
        {
          table: "base_field_option",
          ownerColumn: "field_id",
          ownerId: field.id,
        },
        before.id,
        change.after?.toLowerCase() ?? null,
      );
      if (position === null) return { status: "invalid_after" };
    }
    await client.query(
      `UPDATE base_field_option
            SET name = COALESCE($2::text, name), color = COALESCE($3::text, color),
                active = COALESCE($4::boolean, active), position = COALESCE($5::numeric, position),
                icon = CASE WHEN $6::boolean THEN $7::text ELSE icon END
          WHERE id = $1`,
      [
        before.id,
        name ?? null,
        change.color ?? null,
        change.active ?? null,
        position,
        change.icon !== undefined,
        change.icon ?? null,
      ],
    );
    const option = (await selectOption(client, field.id, before.id))!;
    if (
      option.name !== before.name &&
      (await isInKeptFormula(client, field.id))
    ) {
      await outdateFormulas(client, [tableId]);
    }
    if (option.version !== before.version) {
      await recordOption(client, workspaceId, baseId, option);
    }
    return { status: "changed", option };
  });
}
