import type { PoolClient } from "pg";
import {
  hasOptions,
  type BaseFieldType,
  type FieldValue,
} from "@/lib/fields/value";
import type { FieldValues } from "@/lib/fields/values";
import type { ScanStatus } from "@/lib/files/shown";
import type { FormulaType } from "@/lib/formulas/types";
import type { BaseEntryFormula } from "./formula-results";
import { selectShortIds } from "@/lib/tasks/short-id";
import {
  MAX_LOOKUP_VALUES,
  MAX_NAMED_LINKS,
  type LookupAggregation,
} from "./rules";

/** What an entry looks like to whoever reads it, from its row in the database. */

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What an entry is linked with in one field. */
export type BaseEntryLinks = {
  /** The first of those in values, at most MAX_NAMED_LINKS, with their name or title. */
  targets: {
    id: string;
    name: string | null;
    /** Of a task alone. */
    shortId?: string;
  }[];
  /** How many more there are that the actor may not see. */
  hidden: number;
};

/** A file as the reader of an entry sees it. Its content comes from the file itself. */
export type BaseEntryFile = {
  id: string;
  name: string;
  contentType: string;
  /** In bytes. */
  size: number;
  version: number;
  scanStatus: ScanStatus;
};

/** The files of an entry, in one field or attached to the entry itself. */
export type BaseEntryFiles = {
  /** In their order, for a field the same as in values. */
  files: BaseEntryFile[];
  /** How many more there are that the actor may not see. */
  hidden: number;
  /** How many more are in the trash, in a place that the actor sees. */
  unavailable: number;
};

/** What the value of a lookup lacks. */
export type BaseEntryLookup = {
  /** Linked targets that the actor may not see. They count nowhere in the value. */
  hidden: number;
  /** Values of a list beyond the first ones. */
  more: number;
};

/** By field id. The list of a lookup or a formula has values of any type. */
export type BaseEntryValues = Record<
  string,
  FieldValue | (string | number | boolean)[]
>;

export type BaseEntry = {
  id: string;
  tableId: string;
  /** The value of the first field as text, null when it is empty. */
  name: string | null;
  /**
   * By field id, computed ones included. A field that is not listed is empty, one of type link, lookup
   * or file may still have something hidden.
   */
  values: BaseEntryValues;
  /** By field id, without the empty ones. Only when fields of type link were read. */
  links?: Record<string, BaseEntryLinks>;
  /** By field id, without the empty ones. Only when fields of type file were read. */
  files?: Record<string, BaseEntryFiles>;
  /** By field id, without those that lack nothing. Only when fields of type lookup were read. */
  lookups?: Record<string, BaseEntryLookup>;
  /** By field id, why a formula has no value. Only when fields of type formula were read. */
  formulas?: Record<string, BaseEntryFormula>;
  /** Markdown, untrusted, empty when there is none. Of a single entry, and in a list that asks for it. */
  description?: string;
  /** Of the description next to it, 0 as long as there never was one. */
  descriptionRevision?: number;
  /** Only of an entry that somebody added without an account. app: where, null once that is deleted. */
  withoutAccount?: { app: { id: string; name: string } | null };
  version: number;
};

export type EntryRow = Pick<BaseEntry, "id" | "tableId" | "version"> & {
  doc: FieldValues;
  createdAt: Date | string;
  updatedAt: Date | string;
  createdBy: string | null;
  updatedBy: string | null;
};

/** The columns of an EntryRow from the entry e, except tableId. */
export const ENTRY_COLUMNS = `e.id, e.version, e.doc,
            e.created_at AS "createdAt", e.updated_at AS "updatedAt",
            e.created_by AS "createdBy", e.updated_by AS "updatedBy"`;

export type EntryField = {
  id: string;
  type: BaseFieldType;
  /** Of a lookup alone, null when the actor may not see what it reads. */
  lookup?: {
    aggregation: LookupAggregation;
    /** The field it reads, null for a count. */
    fieldId: string | null;
    type: BaseFieldType | null;
    /** Of a formula as in EntryField, for every other type null or left out. */
    result?: FormulaType | null;
  } | null;
  /** Of a formula alone: the type of its values, null when it depends on something the actor may not see. */
  result?: FormulaType | null;
  /** Whether the entries keep them, otherwise they are calculated whenever they are read. */
  kept?: boolean;
  /** Of the conversion that its values are in, see conversion.ts. */
  conversionId?: string | null;
};

/** What a field is compared, ordered and summarized as. */
export type ComparedAs = {
  type: BaseFieldType;
  /** Whether it has several values of that type. */
  list: boolean;
  /** The field with the options. */
  fieldId: string;
};

/** Values of a formula are the same as those of a field with this type. A time is one of an entry. */
export function resultAs(result: FormulaType): Omit<ComparedAs, "fieldId"> {
  switch (result.kind) {
    case "list":
      return { ...resultAs(result.of), list: true };
    case "boolean":
      return { type: "checkbox", list: false };
    case "date":
      return { type: result.time ? "created_at" : "date", list: false };
    default:
      return { type: result.kind, list: false };
  }
}

/** Null for a lookup or a formula of something hidden, which is empty at every entry. */
export function comparedAs({
  id,
  type,
  lookup,
  result,
}: EntryField): ComparedAs | null {
  if (type === "formula") {
    return result ? { ...resultAs(result), fieldId: id } : null;
  }
  if (type !== "lookup") return { type, list: type === "file", fieldId: id };
  if (!lookup) return null;
  const { aggregation, fieldId, type: target } = lookup;
  if (target === "formula" && !lookup.result) return null;
  const read = lookup.result
    ? resultAs(lookup.result)
    : { type: target ?? "number", list: false };
  return {
    type: read.type,
    list: read.list || aggregation === "list",
    fieldId: fieldId ?? id,
  };
}

export const isMoment = (type: BaseFieldType) =>
  type === "created_at" || type === "updated_at";

/** What it takes to read the entries of a table. */
export type EntryShape = {
  /**
   * In their order, the first one names the entry. Empty only when the table was deleted since the
   * caller saw it.
   */
  fields: EntryField[];
  /** The names of the options, when the first field has some. */
  optionNames: Map<unknown, string>;
};

/** The caller has checked that the actor sees the table. */
export async function loadShape(
  client: PoolClient,
  tableId: string,
): Promise<EntryShape> {
  const { rows: fields } = await client.query<EntryField>(
    `SELECT bf.id, bf.type, CASE WHEN bf.type = 'lookup' THEN (
              SELECT json_build_object('aggregation', k.aggregation, 'fieldId', t.id, 'type', t.type,
                                       'result', (SELECT m.result FROM base_formula m WHERE m.field_id = t.id))
                FROM base_lookup k LEFT JOIN base_field t ON t.id = k.target_field_id
               WHERE k.field_id = bf.id) END AS lookup,
            CASE WHEN bf.type = 'formula' THEN (
              SELECT m.result FROM base_formula m WHERE m.field_id = bf.id) END AS result,
            CASE WHEN bf.type = 'formula' THEN EXISTS (
              SELECT 1 FROM base_formula m WHERE m.field_id = bf.id AND m.stored) END AS kept,
            bf.conversion_id AS "conversionId"
       FROM base_field bf WHERE bf.table_id = $1 ORDER BY bf.position, bf.id`,
    [tableId],
  );
  const first = fields[0];
  const { rows: options } =
    first?.type === "single_select"
      ? await client.query<{ id: string; name: string }>(
          "SELECT id, name FROM base_field_option WHERE field_id = $1",
          [first.id],
        )
      : { rows: [] };
  return {
    fields,
    optionNames: new Map(options.map(({ id, name }) => [id, name])),
  };
}

/** All options, inactive ones too, by the field that has them, of what these fields are compared as. */
export async function loadOptionIds(
  client: PoolClient,
  fields: EntryField[],
  fieldIds: string[],
): Promise<Map<string, Set<string>>> {
  const named = new Set(fieldIds.map((id) => id.toLowerCase()));
  const withOptions = fields
    .filter(({ id }) => named.has(id))
    .map(comparedAs)
    .filter((as) => as !== null)
    .filter(({ type }) => hasOptions(type));
  const { rows } =
    withOptions.length > 0
      ? await client.query<{ fieldId: string; ids: string[] }>(
          `SELECT field_id AS "fieldId", json_agg(id) AS ids FROM base_field_option
            WHERE field_id = ANY ($1::uuid[]) GROUP BY field_id`,
          [withOptions.map(({ fieldId }) => fieldId)],
        )
      : { rows: [] };
  return new Map(rows.map(({ fieldId, ids }) => [fieldId, new Set(ids)]));
}

/**
 * The rows without values that are still to be converted, which have the former type of their field. For every
 * row whose document is read. An entry that has changed since it was read counts as not converted.
 */
export async function withoutPending<
  Row extends Pick<EntryRow, "id" | "version" | "doc">,
>(
  client: PoolClient,
  { fields }: Pick<EntryShape, "fields">,
  rows: Row[],
): Promise<Row[]> {
  const converting = fields.filter(({ conversionId }) => conversionId);
  if (converting.length === 0 || rows.length === 0) return rows;
  const { rows: found } = await client.query<{
    key: string;
    converted: string[] | null;
  }>(
    `SELECT e.id || ' ' || e.version AS key, e.converted FROM base_entry e WHERE e.id = ANY ($1::uuid[])`,
    [rows.map(({ id }) => id)],
  );
  const done = new Map(found.map(({ key, converted }) => [key, converted]));
  return rows.map((row) => {
    const doc = { ...row.doc };
    const known = done.get(`${row.id} ${row.version}`) ?? [];
    for (const { id, conversionId } of converting) {
      if (!known.includes(conversionId!)) delete doc[id];
    }
    return { ...row, doc };
  });
}

/** The value of a computed field, undefined for every other type. */
function computedValue(type: BaseFieldType, row: EntryRow) {
  switch (type) {
    case "created_at":
      return new Date(row.createdAt).toISOString();
    case "updated_at":
      return new Date(row.updatedAt).toISOString();
    case "created_by":
      return row.createdBy;
    case "updated_by":
      return row.updatedBy;
  }
}

/** The entry of the row, with the values of the wanted fields or of all, without those of formulas. */
export function toEntry(
  row: EntryRow,
  { fields, optionNames }: EntryShape,
  wanted?: ReadonlySet<string>,
): BaseEntry {
  const values: BaseEntryValues = {};
  for (const { id, type } of fields) {
    // What the document has of a formula can be of an earlier one.
    if ((wanted && !wanted.has(id)) || type === "formula") continue;
    const value = computedValue(type, row) ?? row.doc[id] ?? null;
    if (value !== null) values[id] = value;
  }
  const first = fields[0]!;
  const name = row.doc[first.id] ?? null;
  return {
    id: row.id,
    tableId: row.tableId,
    name:
      name === null
        ? null
        : first.type === "single_select"
          ? (optionNames.get(name) ?? null)
          : String(name),
    values,
    version: row.version,
  };
}

/**
 * Adds the links and files of the entries of a table and what is read through links, of the wanted fields or of all.
 * names: how many links of a field come with a name.
 */
export async function addLinked(
  client: PoolClient,
  tableId: string,
  shape: EntryShape,
  entries: BaseEntry[],
  wanted?: ReadonlySet<string>,
  names = MAX_NAMED_LINKS,
): Promise<BaseEntry[]> {
  return addLookups(
    client,
    tableId,
    shape,
    await addLinks(
      client,
      tableId,
      shape,
      await addFiles(client, tableId, shape, entries, wanted),
      wanted,
      names,
    ),
    wanted,
  );
}

async function addLookups(
  client: PoolClient,
  tableId: string,
  { fields }: EntryShape,
  entries: BaseEntry[],
  wanted?: ReadonlySet<string>,
): Promise<BaseEntry[]> {
  const lookups = new Map(
    fields
      .filter(
        ({ id, type }) => type === "lookup" && (!wanted || wanted.has(id)),
      )
      .map((field) => [field.id, comparedAs(field)]),
  );
  if (lookups.size === 0 || entries.length === 0) return entries;
  const { rows } = await client.query<
    BaseEntryLookup & {
      entryId: string;
      fieldId: string;
      value: BaseEntryValues[string];
    }
  >(
    `SELECT entry_id AS "entryId", field_id AS "fieldId", value, hidden, more
       FROM app.base_entry_lookups($1, $2::uuid[], $3::uuid[], $4::integer)`,
    [
      tableId,
      entries.map(({ id }) => id),
      [...lookups.keys()],
      MAX_LOOKUP_VALUES,
    ],
  );
  const read = new Map(
    entries.map((entry) => [
      entry.id,
      { ...entry, lookups: {} as Record<string, BaseEntryLookup> },
    ]),
  );
  for (const { entryId, fieldId, value, hidden, more } of rows) {
    const entry = read.get(entryId)!;
    const as = lookups.get(fieldId);
    const told = as && isMoment(as.type) ? toTimes(value) : value;
    // A sum may be beyond what JSON.parse can hold.
    if (told !== null && told !== Infinity && told !== -Infinity) {
      entry.values[fieldId] = told;
    }
    if (hidden > 0 || more > 0) entry.lookups[fieldId] = { hidden, more };
  }
  return [...read.values()];
}

const toTimes = (value: BaseEntryValues[string]) =>
  Array.isArray(value)
    ? value.map((time) => new Date(time as string).toISOString())
    : value === null
      ? null
      : new Date(value as string).toISOString();

/** Without the position, which only orders them. */
export const shownFile = ({
  id,
  name,
  contentType,
  size,
  version,
  scanStatus,
}: BaseEntryFile): BaseEntryFile => ({
  id,
  name,
  contentType,
  size,
  version,
  scanStatus,
});

/** By entry and field; without fields those that are attached to the entries themselves. */
export async function selectEntryFiles(
  client: PoolClient,
  tableId: string,
  entryIds: string[],
  fieldIds: string[] | null,
) {
  const { rows } = await client.query<{
    entryId: string;
    fieldId: string | null;
    files: (BaseEntryFile & { position: number })[];
    hidden: number;
    unavailable: number;
  }>(
    `SELECT entry_id AS "entryId", field_id AS "fieldId", files, hidden, unavailable
       FROM app.base_entry_files($1, $2::uuid[], $3::uuid[])`,
    [tableId, entryIds, fieldIds],
  );
  return rows;
}

async function addFiles(
  client: PoolClient,
  tableId: string,
  { fields }: EntryShape,
  entries: BaseEntry[],
  wanted?: ReadonlySet<string>,
): Promise<BaseEntry[]> {
  const ids = fields
    .filter(({ id, type }) => type === "file" && (!wanted || wanted.has(id)))
    .map(({ id }) => id);
  if (ids.length === 0 || entries.length === 0) return entries;
  const filed = new Map(
    entries.map((entry) => [
      entry.id,
      { ...entry, files: {} as Record<string, BaseEntryFiles> },
    ]),
  );
  const rows = await selectEntryFiles(client, tableId, [...filed.keys()], ids);
  for (const { entryId, fieldId, files, hidden, unavailable } of rows) {
    const entry = filed.get(entryId)!;
    if (files.length > 0) entry.values[fieldId!] = files.map(({ id }) => id);
    entry.files[fieldId!] = {
      files: files.map(shownFile),
      hidden,
      unavailable,
    };
  }
  return [...filed.values()];
}

async function addLinks(
  client: PoolClient,
  tableId: string,
  { fields }: EntryShape,
  entries: BaseEntry[],
  wanted: ReadonlySet<string> | undefined,
  names: number,
): Promise<BaseEntry[]> {
  const linkIds = fields
    .filter(({ id, type }) => type === "link" && (!wanted || wanted.has(id)))
    .map(({ id }) => id);
  if (linkIds.length === 0 || entries.length === 0) return entries;
  const { rows } = await client.query<{
    entryId: string;
    fieldId: string;
    ids: string[];
    named: { id: string; name: string | number | null }[];
    hidden: number;
  }>(
    `SELECT entry_id AS "entryId", field_id AS "fieldId", targets AS ids, named, hidden
       FROM app.base_entry_links($1, $2::uuid[], $3::uuid[], $4::integer)`,
    [tableId, entries.map(({ id }) => id), linkIds, names],
  );
  const shortIds = await selectLinkedShortIds(client, rows);
  const linked = new Map(
    entries.map((entry) => [
      entry.id,
      { ...entry, links: {} as Record<string, BaseEntryLinks> },
    ]),
  );
  for (const { entryId, fieldId, ids, named, hidden } of rows) {
    const entry = linked.get(entryId)!;
    if (ids.length > 0) entry.values[fieldId] = ids;
    entry.links[fieldId] = {
      targets: named.map(({ id, name }) => ({
        id,
        name: name === null ? null : String(name),
        ...(shortIds.has(id) && { shortId: shortIds.get(id) }),
      })),
      hidden,
    };
  }
  return [...linked.values()];
}

/** The short ids of the tasks among what is linked. */
async function selectLinkedShortIds(
  client: PoolClient,
  rows: { fieldId: string; named: { id: string }[] }[],
): Promise<Map<string, string>> {
  const linked = rows.flatMap(({ fieldId, named }) =>
    named.map(({ id }) => ({ fieldId, id })),
  );
  if (linked.length === 0) return new Map();
  const { rows: tasks } = await client.query<{ id: string }>(
    `SELECT DISTINCT x.id FROM unnest($1::uuid[], $2::uuid[]) AS x (field_id, id)
       JOIN base_link l ON l.field_id = x.field_id AND l.target_kind = 'task'`,
    [linked.map(({ fieldId }) => fieldId), linked.map(({ id }) => id)],
  );
  return selectShortIds(
    client,
    tasks.map(({ id }) => id),
  );
}
