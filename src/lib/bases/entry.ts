import type { PoolClient } from "pg";
import type { BaseFieldType } from "@/lib/fields/value";
import type { FieldValues } from "@/lib/fields/values";
import { MAX_NAMED_LINKS } from "./rules";

/** What an entry looks like to whoever reads it, from its row in the database. */

/** What an entry is linked with in one field. */
export type BaseEntryLinks = {
  /** The first of those in values, at most MAX_NAMED_LINKS, with their name or title. */
  targets: { id: string; name: string | null }[];
  /** How many more there are that the actor may not see. */
  hidden: number;
};

export type BaseEntry = {
  id: string;
  tableId: string;
  /** The value of the first field as text, null when it is empty. */
  name: string | null;
  /**
   * By field id, computed ones included. A field that is not listed is empty, one of type link may
   * still have hidden links.
   */
  values: FieldValues;
  /** By field id, without the empty ones. Only when fields of type link were read. */
  links?: Record<string, BaseEntryLinks>;
  /** Plain text, empty when there is none. */
  description: string;
  version: number;
};

export type EntryRow = Pick<
  BaseEntry,
  "id" | "tableId" | "description" | "version"
> & {
  doc: FieldValues;
  createdAt: Date | string;
  updatedAt: Date | string;
  createdBy: string | null;
  updatedBy: string | null;
};

/** The columns of an EntryRow from the entry e, except tableId. */
export const ENTRY_COLUMNS = `e.id, e.description, e.version, e.doc,
            e.created_at AS "createdAt", e.updated_at AS "updatedAt",
            e.created_by AS "createdBy", e.updated_by AS "updatedBy"`;

export type EntryField = { id: string; type: BaseFieldType };

/** What it takes to read the entries of a table. */
export type EntryShape = {
  /** In their order, the first one names the entry. */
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
    "SELECT id, type FROM base_field WHERE table_id = $1 ORDER BY position, id",
    [tableId],
  );
  const first = fields[0]!;
  const { rows: options } =
    first.type === "single_select"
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

/** The entry of the row, with the values of the wanted fields or of all. */
export function toEntry(
  row: EntryRow,
  { fields, optionNames }: EntryShape,
  wanted?: ReadonlySet<string>,
): BaseEntry {
  const values: FieldValues = {};
  for (const { id, type } of fields) {
    if (wanted && !wanted.has(id)) continue;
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
    description: row.description,
    version: row.version,
  };
}

/** Adds what the entries of a table are linked with in the wanted fields or in all. */
export async function addLinks(
  client: PoolClient,
  tableId: string,
  { fields }: EntryShape,
  entries: BaseEntry[],
  wanted?: ReadonlySet<string>,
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
    [tableId, entries.map(({ id }) => id), linkIds, MAX_NAMED_LINKS],
  );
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
      })),
      hidden,
    };
  }
  return [...linked.values()];
}
