import type { Actor } from "@/lib/auth/actor";
import {
  getAccountNames,
  getBase,
  getBaseTargetNames,
  listBaseCommentsForExport,
  listBaseEntriesForExport,
  listBaseFieldOptions,
  listBaseFields,
  listBaseTables,
  type BaseField,
  type BaseFieldCursor,
  type BaseFieldOptionCursor,
  type BaseTable,
  type BaseTableCursor,
  type BaseEntryCursor,
  type BaseEntryFile,
  type BaseTargetNames,
  type ExportedBaseEntry,
} from "@/lib/bases";
import { startReading } from "@/lib/bases/formula-live";
import { hasOptions, holdsNoValue } from "@/lib/fields/value";
import { getFilesForArchive } from "@/lib/files";
import type { FormulaType } from "@/lib/formulas/types";
import {
  BASE_FORMAT,
  BASE_FORMAT_VERSION,
  type SourceField,
  type SourceOption,
  type SourceTable,
  type SourceValue,
} from "@/lib/import/bases/format";
import { pathInArchive } from "./archive";
import { allPages, StreamedList } from "./json";

/**
 * A base in the open format of src/lib/import/bases/format.ts, which the import reads again. Every entry is
 * read with the rights of the account: of what it does not see the file tells the number.
 */

const STRUCTURE_PAGE = 200;
const ENTRY_PAGE = 200;
/** Of a table, for the entries whose formulas take longer than their page has time for. */
const CALCULATION_MS = 30_000;
const COMMENT_PAGE = 100;
const NAME_PAGE = 500;

/** The format takes names of 200 characters, those of files can be longer. */
const NAME_MAX_LENGTH = 200;
const nameOf = (name: string) =>
  name.trim().slice(0, NAME_MAX_LENGTH).toWellFormed() || "Ohne Namen";

/** What the entries name, by its id, while they are read. */
export type Named = {
  people: Set<string>;
  files: Map<string, BaseEntryFile>;
};
export const nothingNamed = (): Named => ({
  people: new Set(),
  files: new Map(),
});

export type SourceTableWithFields = {
  source: Omit<SourceTable, "entryCount">;
  /** How the values of each field are told, in the order of the fields. */
  read: ((
    entry: ExportedBaseEntry,
    people: ReadonlyMap<string, string>,
  ) => SourceValue | undefined)[];
  /** The lookups that read accounts, which are told by their name. */
  lookedUpPeople: string[];
};

const isPerson = (type: string) =>
  ["person", "created_by", "updated_by"].includes(type);

/** A type of the format for the results of a formula. It has none for a time and for a list. */
function typeOf(result: FormulaType | null): string {
  switch (result?.kind) {
    case "number":
      return "number";
    case "boolean":
      return "checkbox";
    case "date":
      return result.time ? "datetime" : "date";
    case "list":
      return "list";
    default:
      return "text";
  }
}

/**
 * A table with its fields as the format has them. inFile: the tables that are in the same file; what
 * a field leads to in any other is told by its name.
 */
export async function readSourceTable(
  actor: Actor,
  { id, baseId, name, description }: BaseTable,
  inFile: ReadonlySet<string>,
  named: Named,
): Promise<SourceTableWithFields> {
  const listed = await Array.fromAsync(
    allPages((after: BaseFieldCursor | null) =>
      listBaseFields(actor, baseId, id, { limit: STRUCTURE_PAGE, after }),
    ),
  );
  // A button is no data, and the rule that it runs stays behind.
  const fields = listed.filter(({ type }) => !holdsNoValue(type));
  const targets = await getBaseTargetNames(
    actor,
    fields.flatMap(({ link, lookup }) =>
      [link?.target?.tableId, lookup?.target?.tableId].filter(
        (one) => one !== undefined,
      ),
    ),
    fields.flatMap(({ link, lookup }) =>
      [link?.target?.fieldId, lookup?.target?.fieldId].filter(
        (one) => one != null,
      ),
    ),
  );
  const source: SourceField[] = [];
  for (const field of fields) {
    const options = hasOptions(field.type)
      ? await Array.fromAsync(
          allPages((after: BaseFieldOptionCursor | null) =>
            listBaseFieldOptions(actor, baseId, id, field.id, {
              limit: STRUCTURE_PAGE,
              after,
            }),
          ),
          ({ id, name, color, active }): SourceOption => ({
            ...{ id, name, color, active },
          }),
        )
      : undefined;
    if (isPerson(field.type) && typeof field.defaultValue === "string") {
      named.people.add(field.defaultValue);
    }
    source.push({
      id: field.id,
      name: nameOf(field.name),
      ...(field.description && { description: field.description }),
      ...(field.required && { required: true }),
      ...(field.defaultValue !== null && { defaultValue: field.defaultValue }),
      ...(options && { options }),
      ...typeShape(field, fields, inFile, targets),
    });
  }
  return {
    source: {
      ...{ id, name: nameOf(name), fields: source },
      ...(description && { description }),
    },
    read: fields.map((field) => reader(field, inFile, targets, named)),
    lookedUpPeople: fields.flatMap(({ id, lookup }) =>
      lookup?.target && isPerson(lookup.target.type) ? id : [],
    ),
  };
}

function typeShape(
  { type, format, link, lookup, formula }: BaseField,
  fields: readonly BaseField[],
  inFile: ReadonlySet<string>,
  { tables, fields: fieldNames }: BaseTargetNames,
): Omit<SourceField, "id" | "name"> {
  const outside = (target: { tableId: string; fieldId: string | null }) => {
    const table = tables.get(target.tableId);
    if (!table) return {};
    const { tableId, fieldId } = target;
    return {
      outside: {
        base: { id: table.baseId, name: table.baseName },
        table: { id: tableId, name: table.name },
        ...(fieldId && {
          field: { id: fieldId, name: fieldNames.get(fieldId) ?? null },
        }),
      },
    };
  };
  if (link) {
    const { kind, multiple, target } = link;
    return {
      type,
      link: {
        ...{ kind, multiple },
        ...(target && inFile.has(target.tableId)
          ? { table: target.tableId, otherSide: target.fieldId }
          : target && outside(target)),
      },
    };
  }
  if (lookup) {
    // Its link is in the trash, so there is nothing that it could read.
    if (!fields.some(({ id }) => id === lookup.linkFieldId)) {
      return { type: "text", sourceType: "lookup" };
    }
    const { linkFieldId, aggregation, target } = lookup;
    const isInside = target !== null && inFile.has(target.tableId);
    return {
      type,
      lookup: {
        ...{ link: linkFieldId, aggregation },
        field: isInside ? target.fieldId : null,
        ...(target && !isInside && { ...outside(target), type: target.type }),
      },
    };
  }
  if (formula) {
    const { text, result } = formula;
    const own = format ?? (result?.kind === "number" ? result.format : null);
    return {
      type: typeOf(result),
      sourceType: "formula",
      ...(text !== null && { formula: text }),
      ...(own && result?.kind === "number" && { format: own }),
    };
  }
  return { type, ...(format && { format }) };
}

/** Tells the value of one field. undefined: nothing can be said about it. */
function reader(
  { id, type, link, lookup }: BaseField,
  inFile: ReadonlySet<string>,
  { options }: BaseTargetNames,
  named: Named,
): SourceTableWithFields["read"][number] {
  if (type === "link") {
    const isInside = link?.target != null && inFile.has(link.target.tableId);
    return ({ values, links }) => {
      const ids = (values[id] ?? []) as string[];
      if (ids.length === 0) return links?.[id]?.hidden ? undefined : null;
      if (isInside) return ids;
      const names = new Map(
        links?.[id]?.targets.map((target) => [target.id, target.name]),
      );
      return ids.map((target) => ({
        id: target,
        name: names.get(target) ?? null,
      }));
    };
  }
  if (type === "file") {
    return ({ files }) => {
      const found = files?.[id];
      for (const file of found?.files ?? []) named.files.set(file.id, file);
      return found && found.files.length > 0
        ? found.files.map((file) => file.id)
        : found?.hidden || found?.unavailable
          ? undefined
          : null;
    };
  }
  if (type === "lookup") {
    // Ids that only count in another table: whoever reads the file needs the names.
    const readsPeople = lookup?.target && isPerson(lookup.target.type);
    const readsOptions = lookup?.target && hasOptions(lookup.target.type);
    return ({ values }, people) => {
      const value = values[id];
      if (value === undefined) return undefined;
      const known = readsPeople ? people : readsOptions ? options : null;
      if (!known) return value;
      return [value].flat().map((one) => known.get(String(one)) ?? String(one));
    };
  }
  if (type === "formula") return ({ values }) => values[id];
  return ({ values }) => {
    const value = values[id] ?? null;
    if (isPerson(type) && typeof value === "string") named.people.add(value);
    return value;
  };
}

/**
 * The entries of the table in their order, a page at a time, each with what the format says of its values.
 * A formula with an error and one that the account may not see have none, nor one that takes too long,
 * which notCalculated names.
 */
export async function* readSourceEntries(
  actor: Actor,
  { id: tableId, baseId }: Pick<BaseTable, "id" | "baseId">,
  { source, read, lookedUpPeople }: SourceTableWithFields,
  now: Date,
) {
  const reading = startReading([], now);
  const budget = { ms: CALCULATION_MS };
  for await (const page of allPages(async (after: BaseEntryCursor | null) => {
    const found = await listBaseEntriesForExport(
      actor,
      { baseId, tableId },
      { limit: ENTRY_PAGE, after, reading, budget },
    );
    return found && { items: [found.items], next: found.next };
  })) {
    const people = await getAccountNames(actor, [
      ...new Set(
        page.flatMap(({ values }) =>
          lookedUpPeople.flatMap((id) => [values[id] ?? []].flat().map(String)),
        ),
      ),
    ]);
    for (const entry of page) {
      const values: Record<string, SourceValue> = {};
      const hidden: Record<string, number> = {};
      const more: Record<string, number> = {};
      for (const [index, { id }] of source.fields.entries()) {
        const value = read[index]!(entry, people);
        if (value !== undefined) values[id] = value;
        const notSeen =
          entry.links?.[id]?.hidden ??
          entry.files?.[id]?.hidden ??
          entry.lookups?.[id]?.hidden;
        if (notSeen) hidden[id] = notSeen;
        if (entry.lookups?.[id]?.more) more[id] = entry.lookups[id].more;
      }
      const { notCalculated } = entry;
      yield { entry, values, hidden, more, notCalculated };
    }
  }
}

async function* entries(
  actor: Actor,
  table: BaseTable,
  found: SourceTableWithFields,
  named: Named,
  now: Date,
) {
  const isEmpty = (counts: object) => Object.keys(counts).length === 0;
  for await (const {
    entry,
    values,
    hidden,
    more,
    notCalculated,
  } of readSourceEntries(actor, table, found, now)) {
    const { id, description, attachments, hasComments } = entry;
    const { createdAt, createdBy, updatedAt, updatedBy } = entry;
    for (const by of [createdBy, updatedBy]) if (by) named.people.add(by);
    for (const file of attachments.files) named.files.set(file.id, file);
    yield {
      id,
      ...(description && { description }),
      values,
      ...(!isEmpty(hidden) && { hidden }),
      ...(!isEmpty(more) && { more }),
      ...(notCalculated.length > 0 && { notCalculated }),
      ...{ createdAt, createdBy, updatedAt, updatedBy },
      ...(attachments.files.length > 0 && {
        attachments: attachments.files.map((file) => file.id),
      }),
      ...(attachments.hidden > 0 && { hiddenAttachments: attachments.hidden }),
      ...(hasComments && {
        comments: new StreamedList(comments(actor, id, named)),
      }),
    };
  }
}

async function* comments(actor: Actor, entryId: string, named: Named) {
  for await (const comment of allPages(
    (after: Parameters<typeof listBaseCommentsForExport>[2]["after"]) =>
      listBaseCommentsForExport(actor, entryId, { limit: COMMENT_PAGE, after }),
  )) {
    const { id, author, body, createdAt, editedAt } = comment;
    if (author.account) named.people.add(author.account.id);
    yield {
      id,
      author: author.account?.id ?? null,
      ...(author.tokenName !== null && { agent: nameOf(author.tokenName) }),
      ...{ createdAt, editedAt, body },
    };
  }
}

/** Once everything that names one was read. */
async function* persons(actor: Actor, { people }: Named) {
  const ids = [...people];
  for (let at = 0; at < ids.length; at += NAME_PAGE) {
    const page = ids.slice(at, at + NAME_PAGE);
    const names = await getAccountNames(actor, page);
    for (const id of page) {
      yield { id, name: nameOf(names.get(id) ?? "Gelöschtes Konto") };
    }
  }
}

/** Likewise. path: where the archive of the own area has it, null for a file of another place. */
async function* files(actor: Actor, named: Named) {
  const ids = [...named.files.keys()];
  for (let at = 0; at < ids.length; at += NAME_PAGE) {
    const page = ids.slice(at, at + NAME_PAGE);
    const own = new Map(
      (await getFilesForArchive(actor, page, "own")).map((file) => [
        file.id,
        file,
      ]),
    );
    for (const id of page) {
      const { name, size, contentType } = named.files.get(id)!;
      const file = own.get(id);
      yield {
        ...{ id, name: nameOf(name), size, contentType },
        ...(file && { sha256: file.sha256 }),
        path: file ? pathInArchive(id, file.name) : null,
      };
    }
  }
}

/** What the document of a base holds, for jsonText. Null when the base is not there for the actor. */
export async function readBaseDocument(
  actor: Actor,
  baseId: string,
  asOf: Date,
): Promise<object | null> {
  const base = await getBase(actor, baseId);
  if (!base) return null;
  const tables = await Array.fromAsync(
    allPages((after: BaseTableCursor | null) =>
      listBaseTables(actor, baseId, { limit: STRUCTURE_PAGE, after }),
    ),
  );
  const inFile = new Set(tables.map(({ id }) => id));
  const named = nothingNamed();
  return {
    format: BASE_FORMAT,
    formatVersion: BASE_FORMAT_VERSION,
    exportedAt: asOf.toISOString(),
    source: `buketz:${baseId}`,
    base: {
      name: nameOf(base.name),
      ...(base.description && { description: base.description }),
    },
    tables: new StreamedList(
      (async function* () {
        for (const table of tables) {
          const found = await readSourceTable(actor, table, inFile, named);
          yield {
            ...found.source,
            entries: new StreamedList(
              entries(actor, table, found, named, asOf),
            ),
          };
        }
      })(),
    ),
    // After the entries, because only these tell whom and which files they name.
    persons: new StreamedList(persons(actor, named)),
    files: new StreamedList(files(actor, named)),
  };
}
