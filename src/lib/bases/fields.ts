import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { normalizeEntryName, rotatingColor } from "@/lib/catalogs/rules";
import { withActingAccount } from "@/lib/db";
import { positionBehind } from "@/lib/db/position";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import {
  checkFieldValue,
  hasOptions,
  holdsNoValue,
  isComputed,
  type BaseFieldType,
  type CheckedValue,
  type FieldValue,
} from "@/lib/fields/value";
import { isOptionIcon, type NewFieldOption } from "@/lib/fields/new-options";
import type { FormulaType } from "@/lib/formulas";
import type { NamedKind } from "@/lib/links";
import { clientHasPlacePermission } from "@/lib/permissions";
import { recordChange } from "@/lib/sync";
import { copyFormulas } from "./formula-copy";
import { FITS, fitsResult, type StoredFormula } from "./formula-plan";
import {
  lockFormulas,
  planDependents,
  planFormula,
  resettle,
  showFormulas,
  writeFormulas,
  type FormulaInUse,
  type FormulaText,
  type InvalidFormula,
  type UnfitFormat,
} from "./formula-store";
import { insertBaseFieldOptions } from "./options";
import { normalizeBaseDescription, type LookupAggregation } from "./rules";
import { changingBase, lockWritableBase, UUID, type Refused } from "./shared";

/**
 * The fields of a table, in the order its managers gave them. The first one is the name of an
 * entry. Reading needs project.view in the base, writing project.manage. A field keeps its type
 * unless it is converted, see conversion.ts, and can be deleted, see trash.ts. A field of type link leads to the entries of a table of the workspace, which
 * may have a field for the other side, or to its tasks, projects or pages. One of type lookup reads
 * a field of the entries that such a field leads to, or counts them, whenever an entry is read. One of
 * type formula is calculated from other fields, see formula-store.ts. The files in one of type file are
 * rows of their own like links, see entry-files.ts.
 */

export type NumberFormat =
  { kind: "plain" | "percent" } | { kind: "currency"; currency: string };

/** What can stand in front, because it reads as the name of an entry. */
export const FIRST_FIELD_TYPES: readonly BaseFieldType[] = [
  "text",
  "url",
  "email",
  "number",
  "date",
  "single_select",
];

/** What its values name can be hidden from whoever writes the entry, so none can be demanded. */
const namesRows = (type: BaseFieldType) => type === "link" || type === "file";

const takesNoDefault = (type: BaseFieldType) =>
  namesRows(type) || holdsNoValue(type);

export const BUTTON_LABEL_MAX_LENGTH = 50;

/** Null when it is empty, too long or holds control characters. */
function normalizeButtonLabel(label: string): string | null {
  const text = normalizeEntryName(label);
  return text !== null && [...text].length <= BUTTON_LABEL_MAX_LENGTH
    ? text
    : null;
}

export type BaseFieldLink = {
  /** What the field links to, always one of them. */
  kind: "entry" | NamedKind;
  /** Whether an entry takes several links. */
  multiple: boolean;
  /** Only for entries. Null when the actor may not see the table. */
  target: {
    baseId: string;
    tableId: string;
    /** The field of the other side, null without one. */
    fieldId: string | null;
  } | null;
};

export type BaseFieldLookup = {
  /** The link field of the same table that it reads through. */
  linkFieldId: string;
  /** Null when the actor may not see what it reads. */
  aggregation: LookupAggregation | null;
  /** The field it reads. Null for a count and when the actor may not see it. */
  target: {
    baseId: string;
    tableId: string;
    fieldId: string;
    type: BaseFieldType;
    /** Of a formula alone the type of its values. */
    result?: FormulaType | null;
  } | null;
};

export type BaseFieldFormula = {
  /** With the names of the fields. Null when the actor may not see all that it depends on. */
  text: string | null;
  /** The same with the ids of the fields. */
  stored: string | null;
  /** The type of its values as calculated. The format of the field goes before the one in it. */
  result: FormulaType | null;
  /**
   * Whether the entries keep its values, so that they can be filtered, sorted, grouped and summarized.
   * Otherwise it reads other entries or the time and is calculated whenever an entry is read.
   */
  kept: boolean;
};

export type BaseField = {
  id: string;
  tableId: string;
  name: string;
  /** Plain text, empty when there is none. */
  description: string;
  type: BaseFieldType;
  /**
   * How a number is shown; null for every type but number and formula. Of a formula null is the format
   * that it is calculated with.
   */
  format: NumberFormat | null;
  /** Null for every type but link. */
  link: BaseFieldLink | null;
  /** Null for every type but lookup. */
  lookup: BaseFieldLookup | null;
  /** Null for every type but formula. */
  formula: BaseFieldFormula | null;
  /** Of a button, null for every other type. */
  label: string | null;
  /** Of a button: whether pressing it does something now. Null for every other type. */
  usable: boolean | null;
  required: boolean;
  /** Null when there is none. */
  defaultValue: FieldValue;
  /** Null unless its values, or those that a lookup reads, are being converted to its type. */
  conversion: BaseFieldConversion | null;
  version: number;
};
/** The conversion of the values of a field. Until it is over those that still have the former type are left out. */
export type BaseFieldConversion = {
  from: BaseFieldType;
  /**
   * blocked: only values are left that would be lost although nobody confirmed that. It goes on as soon as
   * somebody writes these entries.
   */
  status: "running" | "blocked";
  /** The entries that had a value when it began, those in the trash included. */
  total: number;
  /** Those of them that are done. */
  done: number;
};
type FieldRow = Omit<BaseField, "formula"> & {
  position: string;
  /** Null as well when the actor may not see it. */
  formula: Pick<StoredFormula, "result" | "stored"> | null;
  /** Whether something that it depends on is deleted. Nothing of what is hidden tells that. */
  lacks: boolean;
};

const COLUMNS = `bf.id, bf.table_id AS "tableId", bf.name, bf.description, bf.type,
       CASE WHEN bf.number_format = 'currency'
              THEN json_build_object('kind', bf.number_format, 'currency', bf.currency)
            WHEN bf.number_format IS NOT NULL THEN json_build_object('kind', bf.number_format)
       END AS format,
       -- Only a link to a base can be hidden, so one that is missing leads to entries.
       CASE WHEN bf.type = 'link' THEN json_build_object(
         'kind', COALESCE((SELECT l.target_kind FROM base_link l WHERE l.field_id = bf.id), 'entry'),
         'multiple', bf.multiple, 'target', (
         SELECT CASE WHEN l.target_kind <> 'entry' THEN NULL
                     WHEN l.field_id = bf.id
                       THEN json_build_object('baseId', l.target_base_id, 'tableId', l.target_table_id,
                                              'fieldId', l.target_field_id)
                     ELSE json_build_object('baseId', l.base_id, 'tableId', l.table_id, 'fieldId', l.field_id) END
           FROM base_link l WHERE bf.id IN (l.field_id, l.target_field_id))) END AS link,
       CASE WHEN bf.type = 'lookup' THEN json_build_object(
         'linkFieldId', bf.link_field_id,
         'aggregation', (SELECT k.aggregation FROM base_lookup k WHERE k.field_id = bf.id),
         'target', (
         SELECT jsonb_build_object('baseId', t.base_id, 'tableId', t.table_id, 'fieldId', t.id, 'type', t.type)
                || CASE WHEN t.type = 'formula' THEN jsonb_build_object(
                     'result', (SELECT m.result FROM base_formula m WHERE m.field_id = t.id)) ELSE '{}' END
           FROM base_lookup k JOIN base_field t ON t.id = k.target_field_id
          WHERE k.field_id = bf.id)) END AS lookup,
       CASE WHEN bf.type = 'formula' THEN (
         SELECT json_build_object('result', m.result, 'stored', m.stored)
           FROM base_formula m WHERE m.field_id = bf.id) END AS formula,
       CASE WHEN bf.type = 'button' THEN (
         SELECT b.label FROM base_button b WHERE b.field_id = bf.id) END AS label,
       CASE WHEN bf.type = 'button' THEN app.is_base_button_usable(bf.id) END AS usable,
       (SELECT json_build_object('from', c.from_type, 'status', CASE WHEN c.blocked THEN 'blocked' ELSE 'running' END,
                                 'total', c.total, 'done', LEAST(c.done, c.total))
          FROM base_conversion c
         WHERE c.field_id = CASE bf.type WHEN 'lookup'
                 THEN (SELECT k.target_field_id FROM base_lookup k WHERE k.field_id = bf.id) ELSE bf.id END) AS conversion,
       bf.required, bf.default_value AS "defaultValue", bf.version, bf.lacks, bf.position::text AS position`;
/** The text of a formula takes showFormulas. */
const toField = (row: FieldRow): BaseField => ({
  id: row.id,
  tableId: row.tableId,
  name: row.name,
  description: row.description,
  type: row.type,
  format: row.format,
  link: row.link,
  lookup: row.lookup,
  formula:
    row.type === "formula"
      ? { text: null, stored: null, result: null, kept: false }
      : null,
  label: row.label,
  usable: row.usable,
  required: row.required,
  defaultValue: row.defaultValue,
  conversion: row.conversion,
  version: row.version,
});

export const toFieldWithFormula = async (
  client: PoolClient,
  row: FieldRow,
): Promise<BaseField> =>
  (await showFormulas(client, row.tableId, [toField(row)]))[0]!;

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
    return field && toFieldWithFormula(client, field);
  });
}

/** The fields of a table that are not available, because something that they depend on is deleted. */
export function listLackingBaseFields(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<Set<string>> {
  return withActingAccount(actor, async (client) => {
    if (!(await seesTable(client, baseId, tableId))) return new Set<string>();
    const { rows } = await client.query<{ id: string }>(
      "SELECT id FROM base_field WHERE table_id = $1 AND lacks",
      [tableId],
    );
    return new Set(rows.map(({ id }) => id));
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
      items: await showFormulas(client, tableId, page.map(toField)),
      next:
        last && rows.length > input.limit
          ? { position: last.position, id: last.id }
          : null,
    };
  });
}

export const recordField = (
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
          "SELECT user_id AS id FROM workspace_member WHERE workspace_id = $1 AND user_id = $2 AND NOT app.is_agent_account(user_id)",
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

/** The columns of a format, or null when the type does not take it. A formula may have none. */
function formatColumns(
  type: BaseFieldType,
  format: NumberFormat | null | undefined,
): [string | null, string | null] | null {
  if (type !== "number" && (type !== "formula" || !format)) {
    return format ? null : [null, null];
  }
  if (!format) return ["plain", null];
  if (format.kind !== "currency") return [format.kind, null];
  return /^[A-Z]{3}$/.test(format.currency)
    ? ["currency", format.currency]
    : null;
}

type Invalid =
  | {
      status:
        | "invalid_name"
        | "invalid_description"
        | "invalid_format"
        /** A label for another type than a button, or one that is empty or too long. */
        | "invalid_label"
        /** Of an option that comes with the field. */
        | "invalid_icon"
        | "no_options";
    }
  /** A computed field is neither required nor has a default. */
  | { status: "computed_type" }
  /** The same goes for a link and for files. */
  | { status: "link_type" }
  /** Missing for a link, a lookup or a formula, or given for another type. */
  | { status: "invalid_link" | "invalid_lookup" | "no_formula" }
  | InvalidFormula
  | UnfitFormat
  | { status: "invalid_default"; message: string };

export type CreateBaseFieldResult =
  | { status: "created"; field: BaseField }
  | Invalid
  /** Never for a new field, nothing depends on it. */
  | FormulaInUse
  /**
   * unknown_target: no table of this workspace that the actor sees. For a lookup unknown_link_field:
   * no field of type link of this table, unknown_target_field: no field of the linked table that the
   * actor sees, unfit_aggregation: it cannot be made of what the field has, and unstored_formula: the
   * field is a formula that is calculated whenever it is read. The others are about the base of the
   * other side.
   */
  | {
      status:
        | "unknown_target"
        | "unknown_link_field"
        | "unknown_target_field"
        | "unfit_aggregation"
        | "unstored_formula"
        | "invalid_other_name"
        | "other_forbidden"
        | "other_archived";
    }
  | Refused;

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
    /** Of a link alone. */
    multiple?: boolean;
    /** Of a lookup alone. */
    linkFieldId?: string;
    required: boolean;
    defaultValue: FieldValue;
  },
  id: string = randomUUID(),
): Promise<string> {
  await client.query(
    `INSERT INTO base_field (id, workspace_id, base_id, table_id, name, description, type,
                             number_format, currency, required, default_value, multiple, link_field_id,
                             position)
     SELECT $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::text, $6::text, $7::text, $8::text,
            $9::text, $10::boolean, $11::jsonb, $12::boolean, $13::uuid, COALESCE(max(position), 0) + 1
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
      input.multiple ?? null,
      input.linkFieldId ?? null,
    ],
  );
  return id;
}

/** Records the fields that were just added. Call it last. */
async function recordNewFields(
  client: PoolClient,
  workspaceId: string,
  fields: { baseId: string; id: string }[],
) {
  for (const { baseId, id } of fields) {
    await recordField(client, workspaceId, baseId, { id, version: 1 });
  }
}

/** What names the entries of a new table. */
export type NewFirstField = {
  name: string;
  description: string;
  type: BaseFieldType;
  format: NumberFormat | null;
};

/** The first field of a new table. */
export async function addNameField(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  tableId: string,
  input: NewFirstField = {
    name: "Name",
    description: "",
    type: "text",
    format: null,
  },
): Promise<void> {
  const name = normalizeEntryName(input.name);
  const description = normalizeBaseDescription(input.description);
  const format = formatColumns(input.type, input.format);
  if (
    name === null ||
    description === null ||
    !format ||
    !FIRST_FIELD_TYPES.includes(input.type)
  ) {
    throw new Error("Not a field that can name an entry");
  }
  const id = await insertField(client, workspaceId, baseId, tableId, {
    name,
    description,
    type: input.type,
    format,
    required: false,
    defaultValue: null,
  });
  await recordNewFields(client, workspaceId, [{ baseId, id }]);
}

/**
 * Copies fields and options to a new table under new ids, which the defaults follow. A link leads to
 * the same as before, without another side there, and one within the table to the copy, with
 * both sides. A lookup reads through the copy of its link. Links to a table that the actor does not
 * see are left out, and so is what reads through them or depends on that. A formula reads the copies.
 */
export async function copyFields(
  client: PoolClient,
  workspaceId: string,
  baseId: string,
  fromTableId: string,
  toTableId: string,
): Promise<void> {
  const found = await client.query<{ id: string }>(
    `SELECT id FROM base_field bf
      WHERE table_id = $1
        AND (type <> 'link' OR EXISTS (SELECT 1 FROM base_link l WHERE bf.id IN (l.field_id, l.target_field_id)))
        -- A count has no target that would be hidden.
        AND (type <> 'lookup' OR EXISTS (SELECT 1 FROM base_lookup k WHERE k.field_id = bf.id)
                             AND EXISTS (SELECT 1 FROM base_link l
                                          WHERE bf.link_field_id IN (l.field_id, l.target_field_id)))
      ORDER BY position, id`,
    [fromTableId],
  );
  const formulas = await copyFormulas(
    client,
    fromTableId,
    found.rows.map(({ id }) => id),
  );
  const options = await client.query<{ id: string }>(
    `SELECT id FROM base_field_option WHERE field_id = ANY ($1::uuid[]) ORDER BY field_id, position, id`,
    [found.rows.map(({ id }) => id)],
  );
  const copies = (rows: { id: string }[]) =>
    JSON.stringify(
      Object.fromEntries(rows.map(({ id }) => [id, randomUUID()])),
    );
  const fields = found.rows.filter(({ id }) => !formulas.leftOut.has(id));
  const fieldIds = copies(fields);
  const optionIds = copies(options.rows);
  await client.query(
    `INSERT INTO base_field (id, workspace_id, base_id, table_id, name, description, type,
                             number_format, currency, required, default_value, multiple, link_field_id,
                             position)
     SELECT ($3::jsonb ->> bf.id::text)::uuid, bf.workspace_id, bf.base_id, $2::uuid, bf.name,
            bf.description, bf.type, bf.number_format, bf.currency, bf.required,
            CASE WHEN bf.type = 'single_select' AND bf.default_value IS NOT NULL
                   THEN $4::jsonb -> (bf.default_value #>> '{}')
                 WHEN bf.type = 'multi_select' AND bf.default_value IS NOT NULL
                   THEN (SELECT jsonb_agg($4::jsonb -> v.id ORDER BY v.n)
                           FROM jsonb_array_elements_text(bf.default_value) WITH ORDINALITY v(id, n))
                 ELSE bf.default_value END,
            bf.multiple, ($3::jsonb ->> bf.link_field_id::text)::uuid, bf.position
       FROM base_field bf WHERE bf.table_id = $1 AND $3::jsonb ->> bf.id::text IS NOT NULL`,
    [fromTableId, toTableId, fieldIds, optionIds],
  );
  await client.query(
    `INSERT INTO base_link (field_id, workspace_id, base_id, table_id, target_kind,
                            target_base_id, target_table_id, target_field_id)
     SELECT ($3::jsonb ->> l.field_id::text)::uuid, l.workspace_id, l.base_id, $2::uuid, l.target_kind, l.target_base_id,
            CASE WHEN l.target_table_id = $1 THEN $2::uuid ELSE l.target_table_id END,
            CASE WHEN l.target_table_id = $1 THEN ($3::jsonb ->> l.target_field_id::text)::uuid END
       FROM base_link l WHERE l.table_id = $1
     UNION ALL
     SELECT ($3::jsonb ->> l.target_field_id::text)::uuid, l.workspace_id, l.target_base_id, $2::uuid, 'entry',
            l.base_id, l.table_id, NULL
       FROM base_link l
      WHERE l.target_table_id = $1 AND l.table_id <> $1 AND l.target_field_id IS NOT NULL`,
    [fromTableId, toTableId, fieldIds],
  );
  await client.query(
    `INSERT INTO base_lookup (field_id, workspace_id, base_id, table_id, aggregation,
                              target_base_id, target_table_id, target_field_id)
     SELECT ($3::jsonb ->> k.field_id::text)::uuid, k.workspace_id, k.base_id, $2::uuid, k.aggregation, k.target_base_id,
            CASE WHEN k.target_table_id = $1 THEN $2::uuid ELSE k.target_table_id END,
            CASE WHEN k.target_table_id = $1 THEN ($3::jsonb ->> k.target_field_id::text)::uuid
                 ELSE k.target_field_id END
       FROM base_lookup k WHERE k.table_id = $1 AND $3::jsonb ->> k.field_id::text IS NOT NULL`,
    [fromTableId, toTableId, fieldIds],
  );
  await client.query(
    `INSERT INTO base_button (field_id, workspace_id, base_id, table_id, label)
     SELECT ($3::jsonb ->> b.field_id::text)::uuid, b.workspace_id, b.base_id, $2::uuid, b.label
       FROM base_button b WHERE b.table_id = $1 AND $3::jsonb ->> b.field_id::text IS NOT NULL`,
    [fromTableId, toTableId, fieldIds],
  );
  await client.query(
    `INSERT INTO base_field_option (id, workspace_id, base_id, table_id, field_id, name, color, icon, position, active)
     SELECT ($4::jsonb ->> o.id::text)::uuid, o.workspace_id, o.base_id, $2::uuid,
            ($3::jsonb ->> o.field_id::text)::uuid, o.name, o.color, o.icon, o.position, o.active
       FROM base_field_option o WHERE o.table_id = $1 AND $4::jsonb ->> o.id::text IS NOT NULL`,
    [fromTableId, toTableId, fieldIds, optionIds],
  );
  const copyOf = JSON.parse(fieldIds) as Record<string, string>;
  await writeFormulas(client, toTableId, {
    writes: formulas.copies((id) => copyOf[id]!),
    // The first entries have to find a table that calculates.
    outdates: true,
  });
  for (const { id } of fields) {
    const copy = copyOf[id]!;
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

/** What a new field of type link leads to. */
export type NewBaseFieldLink = { multiple: boolean } & (
  | {
      kind: "entry";
      /** A table of the same workspace, which may be the one of the field. */
      tableId: string;
      /** A field of that table to add for the other side. */
      otherSide?: { name: string; multiple: boolean };
    }
  | { kind: NamedKind }
);

/** What a new field of type lookup reads. */
export type NewBaseFieldLookup = {
  /** A field of type link of the same table. */
  linkFieldId: string;
} & (
  | { aggregation: "count" }
  | {
      aggregation: Exclude<LookupAggregation, "count">;
      /** A field of the linked table. */
      fieldId: string;
    }
);

/** Finds the fields of a lookup. A target that is hidden is the same as one that does not exist. */
async function checkLookup(
  client: PoolClient,
  tableId: string,
  lookup: NewBaseFieldLookup,
): Promise<
  | {
      status:
        | "unknown_link_field"
        | "unknown_target_field"
        | "unfit_aggregation"
        | "unstored_formula";
    }
  | { status: "ok"; linkFieldId: string; target: BaseField | null }
> {
  const through = await selectBaseField(client, tableId, lookup.linkFieldId);
  if (!through?.link || through.lacks) return { status: "unknown_link_field" };
  const linkFieldId = through.id;
  if (lookup.aggregation === "count") {
    return { status: "ok", linkFieldId, target: null };
  }
  const { kind, target: table } = through.link;
  if (kind !== "entry") return { status: "unfit_aggregation" };
  const target =
    table && (await selectBaseField(client, table.tableId, lookup.fieldId));
  if (!target) return { status: "unknown_target_field" };
  if (target.type === "formula") {
    // One that the actor may not see depends on other bases and is never kept.
    if (!target.formula?.stored) return { status: "unstored_formula" };
    return fitsResult(lookup.aggregation, target.formula.result)
      ? { status: "ok", linkFieldId, target: toField(target) }
      : { status: "unfit_aggregation" };
  }
  return FITS[lookup.aggregation](target.type)
    ? { status: "ok", linkFieldId, target: toField(target) }
    : { status: "unfit_aggregation" };
}

/** Locks the base, and for another side also its base, in the order of their ids like every writer. */
export async function lockBothBases(
  client: PoolClient,
  baseId: string,
  otherId: string | null,
): Promise<
  | Refused
  | { status: "other_forbidden" | "other_archived" }
  | { status: "ok"; workspaceId: string }
> {
  if (otherId === null || otherId === baseId)
    return lockWritableBase(client, baseId);
  const locked = new Map<
    string,
    Awaited<ReturnType<typeof lockWritableBase>>
  >();
  for (const id of [baseId, otherId].sort()) {
    locked.set(id, await lockWritableBase(client, id));
  }
  const own = locked.get(baseId)!;
  const other = locked.get(otherId)!;
  if (own.status !== "ok" || other.status === "ok") return own;
  return {
    status: other.status === "archived" ? "other_archived" : "other_forbidden",
  };
}

/** The table a link is to lead to, null when the actor sees none with this id in the workspace of the base. */
async function findTarget(
  client: PoolClient,
  ownBaseId: string,
  tableId: string,
): Promise<{ baseId: string; tableId: string } | null> {
  if (!UUID.test(ownBaseId) || !UUID.test(tableId)) return null;
  const { rows } = await client.query<{ baseId: string; tableId: string }>(
    `SELECT t.base_id AS "baseId", t.id AS "tableId"
       FROM base_table t JOIN base b ON b.workspace_id = t.workspace_id
      WHERE t.id = $1 AND b.id = $2`,
    [tableId, ownBaseId],
  );
  return rows[0] ?? null;
}

/** Adds a field behind all others, for a link also the one of its other side. */
export async function createBaseField(
  actor: Actor,
  baseId: string,
  tableId: string,
  input: {
    name: string;
    description?: string;
    type: BaseFieldType;
    format?: NumberFormat | null;
    /** For type link, and only there. */
    link?: NewBaseFieldLink;
    /** For type lookup, and only there. */
    lookup?: NewBaseFieldLookup;
    /** For type formula, and only there. */
    formula?: FormulaText;
    /** Of a button alone, its name without one. */
    label?: string;
    required?: boolean;
    defaultValue?: FieldValue;
    /** Of a select field, added with it. */
    options?: NewFieldOption[];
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
  if (input.label !== undefined && type !== "button") {
    return { status: "invalid_label" };
  }
  const label =
    type !== "button"
      ? null
      : input.label === undefined
        ? [...name].slice(0, BUTTON_LABEL_MAX_LENGTH).join("").trim()
        : normalizeButtonLabel(input.label);
  if (type === "button" && label === null) return { status: "invalid_label" };
  const { link } = input;
  if ((type === "link") !== (link !== undefined)) {
    return { status: "invalid_link" };
  }
  if ((type === "lookup") !== (input.lookup !== undefined)) {
    return { status: "invalid_lookup" };
  }
  if ((type === "formula") !== (input.formula !== undefined)) {
    return { status: "no_formula" };
  }
  if (takesNoDefault(type) && (required || defaultValue !== null)) {
    return { status: "link_type" };
  }
  const toEntries = link?.kind === "entry" ? link : undefined;
  const otherSide = toEntries?.otherSide;
  const otherName = otherSide ? normalizeEntryName(otherSide.name) : null;
  if (otherSide && otherName === null) return { status: "invalid_other_name" };
  const options: Parameters<typeof insertBaseFieldOptions>[4] = [];
  const taken = new Set<string>();
  for (const [at, option] of (input.options ?? []).entries()) {
    const optionName = normalizeEntryName(option.name);
    if (optionName === null || taken.has(optionName.toLowerCase())) {
      return { status: "invalid_name" };
    }
    if (!isOptionIcon(option.icon)) return { status: "invalid_icon" };
    taken.add(optionName.toLowerCase());
    options.push({
      name: optionName,
      color: option.color ?? rotatingColor(at),
      icon: option.icon,
      active: true,
    });
  }
  if (options.length > 0 && !hasOptions(type)) return { status: "no_options" };
  return changingBase<CreateBaseFieldResult>(actor, async (client) => {
    // Also for a link, whose table nobody deletes meanwhile.
    if (input.formula !== undefined || input.lookup || link) {
      await lockFormulas(client, baseId);
    }
    const target =
      toEntries && (await findTarget(client, baseId, toEntries.tableId));
    const base = await lockBothBases(
      client,
      baseId.toLowerCase(),
      otherSide && target ? target.baseId : null,
    );
    if (base.status !== "ok") return base;
    if (!(await seesTable(client, baseId, tableId))) {
      return { status: "not_found" };
    }
    if (target === null) return { status: "unknown_target" };
    const lookup =
      input.lookup && (await checkLookup(client, tableId, input.lookup));
    if (lookup && lookup.status !== "ok") return lookup;
    const formula =
      input.formula === undefined
        ? null
        : await planFormula(
            client,
            { baseId, tableId, formula: input.formula },
            { id: null, format: input.format ?? null },
          );
    if (formula && formula.status !== "ok") return formula;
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
    await insertField(
      client,
      base.workspaceId,
      baseId,
      tableId,
      {
        name,
        description,
        type,
        format,
        multiple: link?.multiple,
        linkFieldId: lookup?.linkFieldId,
        required,
        defaultValue: checked,
      },
      id,
    );
    if (options.length > 0) {
      await insertBaseFieldOptions(
        client,
        base.workspaceId,
        baseId,
        { id, tableId },
        options,
      );
    }
    if (label !== null) {
      await client.query(
        `INSERT INTO base_button (field_id, workspace_id, base_id, table_id, label)
         VALUES ($1, $2, $3, $4, $5)`,
        [id, base.workspaceId, baseId, tableId, label],
      );
    }
    const added: { baseId: string; id: string }[] = [{ baseId, id }];
    if (link) {
      let otherId: string | null = null;
      if (target && otherSide) {
        otherId = await insertField(
          client,
          base.workspaceId,
          target.baseId,
          target.tableId,
          {
            name: otherName!,
            description: "",
            type,
            format,
            multiple: otherSide.multiple,
            required: false,
            defaultValue: null,
          },
        );
        added.push({ baseId: target.baseId, id: otherId });
      }
      await client.query(
        `INSERT INTO base_link (field_id, workspace_id, base_id, table_id, target_kind,
                                target_base_id, target_table_id, target_field_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          id,
          base.workspaceId,
          baseId,
          tableId,
          link.kind,
          target?.baseId ?? null,
          target?.tableId ?? null,
          otherId,
        ],
      );
    }
    if (lookup) {
      await client.query(
        `INSERT INTO base_lookup (field_id, workspace_id, base_id, table_id, aggregation,
                                  target_base_id, target_table_id, target_field_id)
         SELECT $1, $2, $3, $4, $5, t.base_id, t.table_id, t.id
           FROM (SELECT 1) one LEFT JOIN base_field t ON t.id = $6`,
        [
          id,
          base.workspaceId,
          baseId,
          tableId,
          input.lookup!.aggregation,
          lookup.target?.id ?? null,
        ],
      );
    }
    if (formula) await writeFormulas(client, tableId, formula, id);
    const field = await toFieldWithFormula(
      client,
      (await selectBaseField(client, tableId, id))!,
    );
    await recordNewFields(client, base.workspaceId, added);
    return { status: "created", field };
  });
}

/** Whether it is the first field of its table, which has to stay. */
export async function namesEntries(
  client: PoolClient,
  field: { id: string; tableId: string },
): Promise<boolean> {
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM base_field WHERE table_id = $1 ORDER BY position, id LIMIT 1",
    [field.tableId],
  );
  return rows[0]?.id === field.id;
}

export type BaseFieldChange = {
  /** The version the change is based on. */
  version: number;
  name?: string;
  description?: string;
  /** Null only for a formula. */
  format?: NumberFormat | null;
  /** Of a link alone. What it leads to never changes. */
  link?: { multiple: boolean };
  /** Of a formula alone, takes the place of the whole text. */
  formula?: FormulaText;
  /** Of a button alone. */
  label?: string;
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
  /** Of so many entries, which a field for one link cannot keep. */
  | { status: "several_links"; entryCount: number }
  /** What reads the field would no longer work. */
  | FormulaInUse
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

/** Renames, describes, formats, limits, requires, calculates, sets the default and moves a field. */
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
  const label =
    change.label === undefined ? undefined : normalizeButtonLabel(change.label);
  if (label === null) return { status: "invalid_label" };
  const description =
    change.description === undefined
      ? undefined
      : normalizeBaseDescription(change.description);
  if (description === null) return { status: "invalid_description" };
  const { formula } = change;
  const affects =
    formula !== undefined || change.format !== undefined || !!change.link;
  return changingBase<ChangeBaseFieldResult>(actor, async (client) => {
    if (affects) await lockFormulas(client, baseId);
    const base = await lockWritableBase(client, baseId);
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
    const newFormat =
      change.format === undefined ? before.format : change.format;
    const format = formatColumns(before.type, newFormat);
    if (!format || (change.format === null && before.type !== "formula")) {
      return { status: "invalid_format" };
    }
    if (
      isComputed(before.type) &&
      (change.required || (change.defaultValue ?? null) !== null)
    ) {
      return { status: "computed_type" };
    }
    if (label !== undefined && before.type !== "button") {
      return { status: "invalid_label" };
    }
    if (change.link && !before.link) return { status: "invalid_link" };
    if (formula !== undefined && before.type !== "formula") {
      return { status: "no_formula" };
    }
    if (
      takesNoDefault(before.type) &&
      (change.required || (change.defaultValue ?? null) !== null)
    ) {
      return { status: "link_type" };
    }
    const multiple = change.link?.multiple ?? before.link?.multiple ?? null;
    // Nobody adds a link meanwhile, writers of either end wait for the lock of the base.
    if (before.link?.multiple && !multiple) {
      const { rows } = await client.query<{ entryCount: number }>(
        `SELECT app.base_entries_with_several_links($1) AS "entryCount"`,
        [before.id],
      );
      const { entryCount } = rows[0]!;
      if (entryCount > 0) return { status: "several_links", entryCount };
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
    if (
      before.type === "formula" &&
      !before.formula &&
      change.format &&
      formula === undefined
    ) {
      return { status: "unfit_format" };
    }
    const plan =
      formula !== undefined
        ? await planFormula(
            client,
            { baseId, tableId, formula },
            { id: before.id, format: newFormat },
          )
        : affects
          ? await planDependents(client, before, {
              format: newFormat,
              multiple,
            })
          : null;
    if (plan && plan.status !== "ok") return plan;
    await client.query(
      `UPDATE base_field
          SET name = $2, description = $3, number_format = $4, currency = $5,
              required = $6, default_value = $7::jsonb, position = $8::numeric, multiple = $9::boolean
        WHERE id = $1`,
      [
        before.id,
        name ?? before.name,
        description ?? before.description,
        ...format,
        change.required ?? before.required,
        defaultValue === null ? null : JSON.stringify(defaultValue),
        position,
        multiple,
      ],
    );
    if (label !== undefined) {
      await client.query(
        "UPDATE base_button SET label = $2 WHERE field_id = $1",
        [before.id, label],
      );
    }
    const written = plan ? await writeFormulas(client, tableId, plan) : [];
    if (plan?.concealed.length) {
      const { settled } = await resettle(client, tableId, plan.concealed);
      written.push(...settled);
    }
    const field = await toFieldWithFormula(
      client,
      (await selectBaseField(client, tableId, before.id))!,
    );
    if (field.version !== before.version) {
      await recordField(client, base.workspaceId, baseId, field);
    }
    for (const { id, baseId, version } of written) {
      if (id === before.id || version === null) continue;
      await recordField(client, base.workspaceId, baseId, { id, version });
    }
    return { status: "changed", field };
  });
}
