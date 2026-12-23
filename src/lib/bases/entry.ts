import type { PoolClient } from "pg";
import type { BaseFieldType } from "@/lib/fields/value";
import type { FieldValues } from "@/lib/fields/values";

/** What an entry looks like to whoever reads it, from its row in the database. */

export type BaseEntry = {
  id: string;
  tableId: string;
  /** The value of the first field as text, null when it is empty. */
  name: string | null;
  /** By field id, computed ones included. A field that is not listed is empty. */
  values: FieldValues;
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
