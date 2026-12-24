import type { Actor } from "@/lib/auth/actor";
import {
  getBaseField,
  listBaseEntries,
  listBaseFieldOptions,
  listBaseFields,
  listBasePeople,
  type BaseEntry,
  type BaseField,
  type BasePerson,
} from "@/lib/bases";
import { hasOptions } from "@/lib/fields/value";
import { ENTRIES_PER_PAGE, type EntryField, type ShownAs } from "./types";

async function shownAs(
  actor: Actor,
  baseId: string,
  { tableId, id, type, format }: BaseField,
): Promise<ShownAs> {
  const options = hasOptions(type)
    ? await listBaseFieldOptions(actor, baseId, tableId, id, {
        limit: 500,
        after: null,
      })
    : null;
  return { type, format, options: options?.items ?? [] };
}

/** What a lookup shows is told by the field it reads, in whatever base that is. */
async function lookupAs(
  actor: Actor,
  { lookup }: BaseField,
): Promise<ShownAs | null> {
  if (!lookup?.aggregation) return null;
  const { aggregation, target } = lookup;
  if (aggregation === "count") {
    return { type: "number", format: null, options: [] };
  }
  const read =
    target &&
    (await getBaseField(actor, target.baseId, target.tableId, target.fieldId));
  return read && shownAs(actor, target.baseId, read);
}

export type TableData = {
  /** In their order, the first one names the entry. */
  fields: EntryField[];
  entries: BaseEntry[];
  hasMore: boolean;
  people: BasePerson[];
};

/** A table with its first entries. Null when the actor does not see it. */
export async function loadTable(
  actor: Actor,
  baseId: string,
  tableId: string,
  pages: number,
): Promise<TableData | null> {
  const [listed, page] = await Promise.all([
    listBaseFields(actor, baseId, tableId, { limit: 500, after: null }),
    // In one go, so that nothing is missing or twice between two pages while others add entries.
    listBaseEntries(actor, baseId, tableId, {
      limit: pages * ENTRIES_PER_PAGE,
      after: null,
    }),
  ]);
  if (!listed || page.status !== "ok") return null;
  const fields = await Promise.all(
    listed.items.map(async (field) => ({
      ...(await shownAs(actor, baseId, field)),
      id: field.id,
      name: field.name,
      description: field.description,
      required: field.required,
      defaultValue: field.defaultValue,
      reads: await lookupAs(actor, field),
    })),
  );
  const naming = fields.filter(({ type, reads }) =>
    ["person", "created_by", "updated_by"].includes(reads?.type ?? type),
  );
  const named = page.items.flatMap(({ values }) =>
    naming.flatMap(({ id }) => (values[id] ?? []) as string | string[]),
  );
  return {
    fields,
    entries: page.items,
    hasMore: page.next !== null,
    // A new entry names whoever adds it.
    people: await listBasePeople(actor, baseId, [
      ...new Set([...named, actor.accountId]),
    ]),
  };
}
