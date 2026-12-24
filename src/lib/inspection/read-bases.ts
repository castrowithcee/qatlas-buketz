import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import {
  getAccountNames,
  getBase,
  getBaseTable,
  listBaseComments,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  listEntryFiles,
  getBaseEntry,
  type BaseEntry,
  type BaseEntryCursor,
  type BaseEntryFiles,
  type BaseEntryRef,
  type BaseField,
  type BaseFieldCursor,
  type BaseFieldOption,
  type BaseFieldOptionCursor,
  type BaseTable,
  type BaseTableCursor,
  type ListBaseCommentsResult,
} from "@/lib/bases";
import { allPages } from "@/lib/export/json";
import { hasOptions, holdsNoValue, MAX_ENTRY_FILES } from "@/lib/fields/value";
import { read } from "./read";

/**
 * What whoever inspects reads of the bases in the area, by the rules of read.ts. The log names three
 * kinds of objects: the base with the names of its tables, a table with the values of its entries,
 * whichever part of them is loaded, and a single entry with its description, comments and files. The files
 * of a base come from listInspectedFiles, their contents each with an entry of its own.
 *
 * Links, lookups and formulas show what the base itself holds. What they find in another place counts with
 * the rights that the actor has there anyway, so of another base of the area only that something is hidden.
 */

const PAGE = 200;

type Named = { id: string; name: string };
type InspectedTableHead = Pick<
  BaseTable,
  "id" | "name" | "description" | "entryCount"
>;
const tableHead = ({
  id,
  name,
  description,
  entryCount,
}: BaseTable): InspectedTableHead => ({ id, name, description, entryCount });

export type InspectedBase = {
  base: Named & { description: string; archived: boolean };
  /** In their order. */
  tables: InspectedTableHead[];
};

export function getInspectedBase(
  actor: Actor,
  inspectionId: string,
  baseId: string,
): Promise<InspectedBase | null> {
  return read(actor, inspectionId, { kind: "base", id: baseId }, async () => {
    const base = await getBase(actor, baseId);
    if (!base) return null;
    const { id, name, description, archived } = base;
    const tables = await Array.fromAsync(
      allPages((after: BaseTableCursor | null) =>
        listBaseTables(actor, baseId, { limit: PAGE, after }),
      ),
    );
    return {
      base: { id, name, description, archived },
      tables: tables.map(tableHead),
    };
  });
}

type InspectedFields = {
  /** In their order, the first one names an entry. */
  fields: BaseField[];
  /**
   * Of the fields with options and of those of the same base that a lookup here reads, by the id of the
   * field, inactive ones included.
   */
  options: Record<string, BaseFieldOption[]>;
};

/** Without buttons, which hold nothing to read. */
async function allFields(actor: Actor, baseId: string, tableId: string) {
  const fields = await Array.fromAsync(
    allPages((after: BaseFieldCursor | null) =>
      listBaseFields(actor, baseId, tableId, { limit: PAGE, after }),
    ),
  );
  return fields.filter(({ type }) => !holdsNoValue(type));
}

async function readFields(
  actor: Actor,
  baseId: string,
  tableId: string,
): Promise<InspectedFields> {
  const fields = await allFields(actor, baseId, tableId);
  const options: InspectedFields["options"] = {};
  for (const { id, type, lookup } of fields) {
    const from = lookup
      ? lookup.target
      : { baseId, tableId, fieldId: id, type };
    if (from?.baseId !== baseId || !hasOptions(from.type)) continue;
    options[from.fieldId] ??= await Array.fromAsync(
      allPages((after: BaseFieldOptionCursor | null) =>
        listBaseFieldOptions(actor, baseId, from.tableId, from.fieldId, {
          limit: PAGE,
          after,
        }),
      ),
    );
  }
  return { fields, options };
}

export type InspectedTable = InspectedFields & {
  base: Named;
  table: InspectedTableHead;
};

async function selectBaseOf(
  client: PoolClient,
  tableId: string,
): Promise<Named | undefined> {
  const { rows } = await client.query<Named>(
    "SELECT b.id, b.name FROM base_table t JOIN base b ON b.id = t.base_id WHERE t.id = $1",
    [tableId],
  );
  return rows[0];
}

/** The table with its fields. Its entries come from listInspectedEntries. */
export function getInspectedTable(
  actor: Actor,
  inspectionId: string,
  tableId: string,
): Promise<InspectedTable | null> {
  const object = { kind: "base_table" as const, id: tableId };
  return read(actor, inspectionId, object, async (client) => {
    const base = await selectBaseOf(client, tableId);
    const table = base && (await getBaseTable(actor, base.id, tableId));
    if (!table) return null;
    return {
      base,
      table: tableHead(table),
      ...(await readFields(actor, base.id, tableId)),
    };
  });
}

/** By their id the accounts that values of these fields name, lookups that read one included. */
async function readPeople(
  actor: Actor,
  fields: BaseField[],
  entries: BaseEntry[],
): Promise<Record<string, string>> {
  const naming = fields.filter(({ type, lookup }) =>
    ["person", "created_by", "updated_by"].includes(
      lookup?.target?.type ?? type,
    ),
  );
  const ids = entries.flatMap(({ values }) =>
    naming.flatMap(({ id }) => [values[id] ?? []].flat().map(String)),
  );
  return Object.fromEntries(await getAccountNames(actor, [...new Set(ids)]));
}

export type InspectedEntries = {
  /** With their values, without descriptions. */
  items: BaseEntry[];
  /** The names of the accounts that the values name, by their id. */
  people: Record<string, string>;
  /** Where the next page starts; null on the last page. */
  next: BaseEntryCursor | null;
};

/** One part of the entries of a table, in its order. */
export function listInspectedEntries(
  actor: Actor,
  inspectionId: string,
  tableId: string,
  input: { limit: number; after: BaseEntryCursor | null },
): Promise<InspectedEntries | null> {
  const object = { kind: "base_table" as const, id: tableId };
  return read(actor, inspectionId, object, async (client) => {
    const base = await selectBaseOf(client, tableId);
    const page =
      base && (await listBaseEntries(actor, base.id, tableId, input));
    if (page?.status !== "ok") return null;
    const fields = await allFields(actor, base!.id, tableId);
    const { items, next } = page;
    return { items, next, people: await readPeople(actor, fields, items) };
  });
}

export type InspectedEntry = InspectedFields & {
  base: Named;
  table: Named;
  /** With its description, Markdown and untrusted. */
  entry: BaseEntry;
  people: Record<string, string>;
  /** Attached to the entry itself. Contents come from inspectedFileContentPath. */
  attachments: BaseEntryFiles;
};

/** Where the entry lies, with the names. Undefined when it is not there. */
async function selectRef(client: PoolClient, entryId: string) {
  const { rows } = await client.query<
    BaseEntryRef & { baseName: string; tableName: string }
  >(
    `SELECT e.base_id AS "baseId", e.table_id AS "tableId", e.id AS "entryId",
            b.name AS "baseName", t.name AS "tableName"
       FROM base_entry e JOIN base b ON b.id = e.base_id JOIN base_table t ON t.id = e.table_id
      WHERE e.id = $1`,
    [entryId],
  );
  return rows[0];
}

export function getInspectedEntry(
  actor: Actor,
  inspectionId: string,
  entryId: string,
): Promise<InspectedEntry | null> {
  const object = { kind: "base_entry" as const, id: entryId };
  return read(actor, inspectionId, object, async (client) => {
    const at = await selectRef(client, entryId);
    if (!at) return null;
    const { baseId, tableId, baseName, tableName } = at;
    const entry = await getBaseEntry(actor, baseId, tableId, entryId);
    const attached = await listEntryFiles(actor, at, {
      limit: MAX_ENTRY_FILES,
      after: null,
    });
    if (!entry || !attached) return null;
    const { items: files, hidden, unavailable } = attached;
    const shape = await readFields(actor, baseId, tableId);
    return {
      base: { id: baseId, name: baseName },
      table: { id: tableId, name: tableName },
      ...shape,
      entry,
      people: await readPeople(actor, shape.fields, [entry]),
      attachments: { files, hidden, unavailable },
    };
  });
}

export function listInspectedEntryComments(
  actor: Actor,
  inspectionId: string,
  entryId: string,
  input: Parameters<typeof listBaseComments>[2],
): Promise<ListBaseCommentsResult | null> {
  const object = { kind: "base_entry" as const, id: entryId };
  return read(actor, inspectionId, object, async (client) => {
    const at = await selectRef(client, entryId);
    return at ? listBaseComments(actor, at, input) : null;
  });
}
