import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEntryName } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldValue,
  hasOptions,
  isComputed,
  type BaseFieldType,
  type CheckedValue,
  type FieldValue,
} from "@/lib/fields/value";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { normalizeBaseDescription } from "./rules";
import { lockBase, UUID, type Refused } from "./shared";

/**
 * The fields of a table, in the order its managers gave them. The first one is the name of an
 * entry. Reading needs project.view in the base, writing project.manage. A field keeps its type
 * and is never removed.
 */

export type NumberFormat =
  { kind: "plain" | "percent" } | { kind: "currency"; currency: string };

/** What can stand in front, because it reads as the name of an entry. */
const FIRST_FIELD_TYPES: readonly BaseFieldType[] = [
  "text",
  "url",
  "email",
  "number",
  "date",
  "single_select",
];

export type BaseField = {
  id: string;
  tableId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  type: BaseFieldType;
  /** How a number is shown; null for every other type. */
  format: NumberFormat | null;
  required: boolean;
  /** Null when there is none. */
  defaultValue: FieldValue;
  version: number;
};
type FieldRow = BaseField & { position: string };

const COLUMNS = `bf.id, bf.table_id AS "tableId", bf.name, bf.description, bf.type,
       CASE WHEN bf.number_format = 'currency'
              THEN json_build_object('kind', bf.number_format, 'currency', bf.currency)
            WHEN bf.number_format IS NOT NULL THEN json_build_object('kind', bf.number_format)
       END AS format,
       bf.required, bf.default_value AS "defaultValue", bf.version, bf.position::text AS position`;
const toField = (row: FieldRow): BaseField => ({
  id: row.id,
  tableId: row.tableId,
  name: row.name,
  description: row.description,
  type: row.type,
  format: row.format,
  required: row.required,
  defaultValue: row.defaultValue,
  version: row.version,
});

/** Whether the actor sees this table of this base. */
export async function seesTable(
  client: PoolClient,
  baseId: string,
  tableId: string,
): Promise<boolean> {
  if (!UUID.test(baseId) || !UUID.test(tableId)) return false;
  if (
    !(await clientHasPlacePermission(client, "base", baseId, "project.view"))
  ) {
    return false;
  }
  const { rowCount } = await client.query(
    "SELECT 1 FROM base_table WHERE id = $1 AND base_id = $2",
    [tableId, baseId],
  );
  return rowCount === 1;
}

/** One field of a table of the base. The caller has checked base and table. */
export async function selectBaseField(
  client: PoolClient,
  tableId: string,
  fieldId: string,
): Promise<FieldRow | null> {
  if (!UUID.test(fieldId)) return null;
  const { rows } = await client.query<FieldRow>(
    `SELECT ${COLUMNS} FROM base_field bf WHERE bf.table_id = $1 AND bf.id = $2`,
    [tableId, fieldId],
  );
  return rows[0] ?? null;
}

/** One field; null when it does not exist in this table for the actor. */
export function getBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
): Promise<BaseField | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    const field = await selectBaseField(client, tableId, fieldId);
    return field && toField(field);
  });
}

export type BaseFieldCursor = { position: string; id: string };
export type BaseFieldPage = {
  items: BaseField[];
  /** Where the next page starts; null on the last page. */
  next: BaseFieldCursor | null;
};

/** One page of the fields in their order; null when the table does not exist for the actor. */
export function listBaseFields(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: { limit: number; after: BaseFieldCursor | null },
): Promise<BaseFieldPage | null> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return null;
    // One extra row tells whether another page follows.
    const { rows } = await client.query<FieldRow>(
      `SELECT ${COLUMNS} FROM base_field bf
        WHERE bf.table_id = $1
          AND ($2::numeric IS NULL OR (bf.position, bf.id) > ($2::numeric, $3::uuid))
        ORDER BY bf.position, bf.id LIMIT $4`,
      [
        tableId,
        input.after?.position ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const page = rows.slice(0, input.limit);
    const last = page.at(-1);
    return {
      items: page.map(toField),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

const recordField = (
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  field: { id: string; version: number },
) =>
  recordChange(client, {
    workspaceId,
    projectId: baseId,
    objectType: "base_field",
    objectId: field.id,
    kind: "upsert",
    version: field.version,
  });

/**
 * Checks a default with checkFieldValue. What the current one refers to can stay, even if it can
 * no longer be chosen.
 */
async function checkDefault(
  client: PoolClient,
  workspaceId: string,
  field: { id: string; type: BaseFieldType },
  raw: unknown,
  current: FieldValue,
): Promise<CheckedValue> {
  const kept = [current].flat().filter((id) => typeof id === "string");
  let optionIds: string[] = [];
  let accountIds: string[] = [];
  if (hasOptions(field.type)) {
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM base_field_option WHERE field_id = $1 AND active",
      [field.id],
    );
    optionIds = [...kept, ...rows.map(({ id }) => id)];
  } else if (field.type === "person" && typeof raw === "string") {
    const { rows } = UUID.test(raw)
      ? await client.query<{ id: string }>(
          "SELECT user_id AS id FROM workspace_member WHERE workspace_id = $1 AND user_id = $2",
          [workspaceId, raw],
        )
      : { rows: [] };
    accountIds = [...kept, ...rows.map(({ id }) => id)];
  }
  return checkFieldValue(field.type, raw, {
    optionIds: new Set(optionIds),
    accountIds: new Set(accountIds),
  });
}

/** The columns of a format, or null when the type does not take it. */
function formatColumns(
  type: BaseFieldType,
  format: NumberFormat | null | undefined,
): [string | null, string | null] | null {
  if (type !== "number") return format ? null : [null, null];
  if (!format) return ["plain", null];
  if (format.kind !== "currency") return [format.kind, null];
  return /^[A-Z]{3}$/.test(format.currency)
    ? ["currency", format.currency]
    : null;
}

type Invalid =
  | { status: "invalid_name" | "invalid_description" | "invalid_format" }
  /** A computed field is neither required nor has a default. */
  | { status: "computed_type" }
  | { status: "invalid_default"; message: string };

export type CreateBaseFieldResult =
  { status: "created"; field: BaseField } | Invalid | Refused;

async function insertField(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  tableId: string,
  input: {
    name: string;
    description: string;
    type: BaseFieldType;
    format: [string | null, string | null];
    required: boolean;
    defaultValue: FieldValue;
  },
  id: string = randomUUID(),
): Promise<BaseField> {
  await client.query(
    `INSERT INTO base_field (id, workspace_id, base_id, table_id, name, description, type,
                             number_format, currency, required, default_value, position)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::text,
            $9::text, $10::boolean, $11::jsonb, COALESCE(max(position), 0) + 1
       FROM base_field WHERE table_id = $4`,
    [
      id,
      workspaceId,
      baseId,
      tableId,
      input.name,
      input.description,
      input.type,
      ...input.format,
      input.required,
      input.defaultValue === null ? null : JSON.stringify(input.defaultValue),
    ],
  );
  const field = toField((await selectBaseField(client, tableId, id))!);
  await recordField(client, workspaceId, baseId, field);
  return field;
}

/** The field every new table starts with. */
export async function addNameField(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  tableId: string,
): Promise<void> {
  await insertField(client, workspaceId, baseId, tableId, {
    name: "Name",
    description: "",
    type: "text",
    format: [null, null],
    required: false,
    defaultValue: null,
  });
}

/** Copies fields and options to a new table under new ids, which the defaults follow. */
export async function copyFields(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  fromTableId: string,
  toTableId: string,
): Promise<void> {
  const fields = await client.query<{ id: string }>(
    "SELECT id FROM base_field WHERE table_id = $1 ORDER BY position, id",
    [fromTableId],
  );
  const options = await client.query<{ id: string }>(
    "SELECT id FROM base_field_option WHERE table_id = $1 ORDER BY field_id, position, id",
    [fromTableId],
  );
  const copies = (rows: { id: string }[]) =>
    JSON.stringify(
      Object.fromEntries(rows.map(({ id }) => [id, randomUUID()])),
    );
  const fieldIds = copies(fields.rows);
  const optionIds = copies(options.rows);
  await client.query(
    `INSERT INTO base_field (id, workspace_id, base_id, table_id, name, description, type,
                             number_format, currency, required, default_value, position)
     SELECT ($3::jsonb ->> bf.id::text)::uuid, bf.workspace_id, bf.base_id, $2::uuid, bf.name,
            bf.description, bf.type, bf.number_format, bf.currency, bf.required,
            CASE WHEN bf.type = 'single_select' AND bf.default_value IS NOT NULL
                   THEN $4::jsonb -> (bf.default_value #>> '{}')
                 WHEN bf.type = 'multi_select' AND bf.default_value IS NOT NULL
                   THEN (SELECT jsonb_agg($4::jsonb -> v.id ORDER BY v.n)
                           FROM jsonb_array_elements_text(bf.default_value) WITH ORDINALITY v(id, n))
                 ELSE bf.default_value END,
            bf.position
       FROM base_field bf WHERE bf.table_id = $1`,
    [fromTableId, toTableId, fieldIds, optionIds],
  );
  await client.query(
    `INSERT INTO base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, position, active)
     SELECT ($4::jsonb ->> o.id::text)::uuid, o.workspace_id, o.base_id, $2::uuid,
            ($3::jsonb ->> o.field_id::text)::uuid, o.name, o.color, o.position, o.active
       FROM base_field_option o WHERE o.table_id = $1`,
    [fromTableId, toTableId, fieldIds, optionIds],
  );
  for (const { id } of fields.rows) {
    const copy = (JSON.parse(fieldIds) as Record<string, string>)[id]!;
    await recordField(client, workspaceId, baseId, { id: copy, version: 1 });
  }
  for (const copy of Object.values<string>(JSON.parse(optionIds))) {
    await recordChange(client, {
      workspaceId,
      projectId: baseId,
      objectType: "base_field_option",
      objectId: copy,
      kind: "upsert",
      version: 1,
    });
  }
}

/** Adds a field behind all others. */
export async function createBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: {
    name: string;
    description?: string;
    type: BaseFieldType;
    format?: NumberFormat | null;
    required?: boolean;
    defaultValue?: FieldValue;
  },
): Promise<CreateBaseFieldResult> {
  const name = normalizeEntryName(input.name);
  if (name === null) return { status: "invalid_name" };
  const description = normalizeBaseDescription(input.description ?? "");
  if (description === null) return { status: "invalid_description" };
  const { type, required = false, defaultValue = null } = input;
  const format = formatColumns(type, input.format);
  if (!format) return { status: "invalid_format" };
  if (isComputed(type) && (required || defaultValue !== null)) {
    return { status: "computed_type" };
  }
  return withActingAccount<CreateBaseFieldResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    const id = randomUUID();
    let checked: FieldValue = null;
    if (defaultValue !== null) {
      const result = await checkDefault(
        client,
        base.workspaceId,
        { id, type },
        defaultValue,
        null,
      );
      if (!result.ok) {
        return { status: "invalid_default", message: result.message };
      }
      checked = result.value;
    }
    const field = await insertField(
      client,
      base.workspaceId,
      baseId,
      tableId,
      { name, description, type, format, required, defaultValue: checked },
      id,
    );
    return { status: "created", field };
  });
}

export type BaseFieldChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  format?: NumberFormat;
  required?: boolean;
  /** Null removes it. */
  defaultValue?: FieldValue;
  /** The field to stand directly behind, null for the front. */
  after?: string | null;
};

export type ChangeBaseFieldResult =
  | { status: "changed"; field: BaseField }
  | Invalid
  /** invalid_after: the field itself or none of this table. */
  | { status: "invalid_after" | "invalid_first_field" }
  | Refused
  | VersionConflict;

/** Whether the move leaves a field in front that can be the name of an entry. */
async function keepsFirstField(
  client: PoolClient,
  tableId: string,
  moved: { id: string; type: BaseFieldType },
  after: string | null,
): Promise<boolean> {
  if (after === null) return FIRST_FIELD_TYPES.includes(moved.type);
  const { rows } = await client.query<{ id: string; type: BaseFieldType }>(
    "SELECT id, type FROM base_field WHERE table_id = $1 ORDER BY position, id LIMIT 2",
    [tableId],
  );
  return rows[0]!.id !== moved.id || FIRST_FIELD_TYPES.includes(rows[1]!.type);
}

/** Renames, describes, formats, requires, sets the default and moves a field. */
export async function changeBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  fieldId: string,
  change: BaseFieldChange,
): Promise<ChangeBaseFieldResult> {
  const name =
    change.name === undefined ? undefined : normalizeEntryName(change.name);
  if (name === null) return { status: "invalid_name" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeBaseDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  return withActingAccount<ChangeBaseFieldResult>(actor, async (client) => {
    const base = await lockBase(client, baseId);
    if (base.status !== "ok") return base;
    const before = (await seesTable(client, baseId, tableId))
      ? await selectBaseField(client, tableId, fieldId)
      : null;
    if (!before) return { status: "not_found" };
    const conflict = await lockVersion(
      client,
      "base_field",
      before.id,
      change.version,
    );
    if (conflict) return conflict;
    const format = formatColumns(before.type, change.format ?? before.format);
    if (!format) return { status: "invalid_format" };
    if (
      isComputed(before.type) &&
      (change.required || (change.defaultValue ?? null) !== null)
    ) {
      return { status: "computed_type" };
    }
    let defaultValue = before.defaultValue;
    if (change.defaultValue !== undefined) {
      defaultValue = null;
      if (change.defaultValue !== null) {
        const result = await checkDefault(
          client,
          base.workspaceId,
          before,
          change.defaultValue,
          before.defaultValue,
        );
        if (!result.ok) {
          return { status: "invalid_default", message: result.message };
        }
        defaultValue = result.value;
      }
    }
    let position: string | null = before.position;
    if (change.after !== undefined) {
      const after = change.after?.toLowerCase() ?? null;
      position = await positionBehind(
        client,
        { table: "base_field", ownerColumn: "table_id", ownerId: tableId },
        before.id,
        after,
      );
      if (position === null) return { status: "invalid_after" };
      if (!(await keepsFirstField(client, tableId, before, after))) {
        return { status: "invalid_first_field" };
      }
    }
    await client.query(
      `UPDATE base_field
          SET name = $2, description = $3, number_format = $4, currency = $5,
              required = $6, default_value = $7::jsonb, position = $8::numeric
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        description ?? before.description,
        ...format,
        change.required ?? before.required,
        defaultValue === null ? null : JSON.stringify(defaultValue),
        position,
      ],
    );
    const field = toField((await selectBaseField(client, tableId, before.id))!);
    if (field.version !== before.version) {
      await recordField(client, base.workspaceId, baseId, field);
    }
    return { status: "changed", field };
  });
}
