import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { recordAttachments } from "@/lib/bases";
import { writeEntries } from "@/lib/bases/entries";
import { muteBaseHistory, nameOperation } from "@/lib/bases/operation";
import { hasOptions, type FieldValue } from "@/lib/fields/value";
import type { FieldValues } from "@/lib/fields/values";
import { linksOfDescription } from "@/lib/links/store";
import { withoutMentions } from "@/lib/notifications/text-mentions";
import { selectTitles } from "@/lib/pages/content-titles";
import { lockPlaces } from "@/lib/places/target";
import {
  entriesOf,
  type EntriesPart,
  type PartBaseField,
  type PartBaseTable,
  type PartEntry,
} from "./parts";
import { releaseUsed, type UsedCopies } from "./use";

/**
 * Writes the entries of a template into a base that is new, inside the transaction that makes it, by the operations
 * that people use. Once its fields are there and in front of what they demand, so that no default fills what the
 * template left empty. First all entries and then their links, which can lead anywhere, also in circles.
 */

type Into = {
  client: PoolClient;
  workspaceId: string;
  baseId: string;
  tables: PartBaseTable[];
  /** By the ids in the template those in the base. Gets the entries. */
  ids: Map<string, string>;
  /** Fields that came as texts. */
  gone: ReadonlySet<string>;
};
type Fields = ReadonlyMap<string, PartBaseField>;
type Input = {
  id?: string;
  version?: number;
  values: FieldValues;
  description?: string;
  original?: { values: FieldValues; position: string };
};

/** Tells how many there are now. */
export async function addEntries(
  into: Into,
  parts: EntriesPart[],
  copies: UsedCopies,
): Promise<number> {
  if (parts.length === 0) return 0;
  const { client, baseId, tables } = into;
  const fields: Fields = new Map(
    tables.flatMap((table) => table.fields).map((field) => [field.id, field]),
  );
  // It is nothing that somebody has changed. And without a name of its own it would hold up whatever else the actor
  // writes into any base until the end.
  await nameOperation(client, "import", randomUUID());
  await muteBaseHistory(client);
  // The locks in the order of everybody who writes entries, because these take several calls.
  await lockPlaces(client, [baseId]);
  await holdTargets(into, fields, parts);
  await releaseUsed(client, copies, baseId);
  const byTable = Map.groupBy(parts, ({ table }) => table);
  let count = 0;
  await withoutMentions(client, async () => {
    for (const some of byTable.values()) {
      let position = 0;
      for (const part of some) {
        await insertPart(into, fields, part, position);
        position += part.count;
      }
      count += position;
    }
    for (const part of parts) await linkPart(into, fields, part);
  });
  return count;
}

/** Keeps the tasks, projects, pages and boards that the entries lead to until the end of the transaction. */
async function holdTargets(
  { client, ids, tables }: Into,
  fields: Fields,
  parts: EntriesPart[],
): Promise<void> {
  const targets = new Set<string>();
  // Not all of them at once, that would fill the memory.
  for (const part of parts) {
    for (const { links = {}, description = "" } of entriesOf(part)) {
      for (const [field, some] of Object.entries(links)) {
        if (fields.get(field)?.link?.kind === "entry") continue;
        for (const id of some) targets.add(id);
      }
      for (const { id } of linksOfDescription(description)) targets.add(id);
    }
  }
  if (targets.size === 0) return;
  await client.query("SELECT app.hold_entry_references($1, $2::uuid[])", [
    ids.get(tables[0]!.id),
    [...targets],
  ]);
}

/** Those of a record by field that the base has, with the ids there. */
const byField = <T>(
  { ids, gone }: Into,
  record: Record<string, T> = {},
): [field: string, id: string, value: T][] =>
  Object.entries(record).flatMap(([field, value]) => {
    const id = gone.has(field) ? undefined : ids.get(field);
    return id ? [[field, id, value]] : [];
  });

async function insertPart(
  into: Into,
  fields: Fields,
  part: EntriesPart,
  before: number,
): Promise<void> {
  const { client, workspaceId, baseId, ids } = into;
  const tableId = ids.get(part.table)!;
  const entries = entriesOf(part);
  const made = await write(
    into,
    tableId,
    entries.map((entry, i) => {
      const values: FieldValues = {};
      for (const [field, id, value] of byField(into, entry.values)) {
        const next = hasOptions(fields.get(field)!.type)
          ? optionsWithIds(value, ids)
          : value;
        if (next !== null) values[id] = next;
      }
      for (const [, id, files] of byField(into, entry.files)) {
        if (files.length > 0) values[id] = files;
      }
      return {
        values,
        description: entry.description || undefined,
        // As a copy it gets no defaults.
        original: { values, position: String(before + i + 1) },
      };
    }),
  );
  for (const [i, { id, attached = [] }] of entries.entries()) {
    const entryId = made[i]!;
    ids.set(id, entryId);
    if (attached.length === 0) continue;
    await client.query(
      "SELECT app.attach_entry_file($1, f.id) FROM unnest($2::uuid[]) WITH ORDINALITY f (id, n) ORDER BY f.n",
      [entryId, attached],
    );
    await recordAttachments(client, workspaceId, { baseId, tableId, entryId });
  }
}

function optionsWithIds(
  value: FieldValue,
  ids: ReadonlyMap<string, string>,
): FieldValue {
  if (!Array.isArray(value)) return ids.get(String(value)) ?? null;
  const kept = value.flatMap((id) => ids.get(id) ?? []);
  return kept.length > 0 ? kept : null;
}

async function linkPart(
  into: Into,
  fields: Fields,
  part: EntriesPart,
): Promise<void> {
  const { ids } = into;
  const linked = entriesOf(part).filter(({ links }) => links);
  if (linked.length === 0) return;
  const seen = await selectSeen(into, fields, linked);
  const inputs = linked.flatMap(({ id, links }): Input[] => {
    const values: FieldValues = {};
    for (const [, field, targets] of byField(into, links)) {
      const kept = targets.flatMap(
        (it) => ids.get(it) ?? (seen.has(it) ? it : []),
      );
      if (kept.length > 0) values[field] = kept;
    }
    // Nobody has changed these fields since the entry was made.
    return Object.keys(values).length > 0
      ? [{ id: ids.get(id)!, version: 1, values }]
      : [];
  });
  if (inputs.length > 0) await write(into, ids.get(part.table)!, inputs);
}

/** What the actor sees now of all that the entries link to outside of the base. The rest stays out without a word. */
async function selectSeen(
  { client, baseId, ids }: Into,
  fields: Fields,
  entries: PartEntry[],
): Promise<Set<string>> {
  const outside = new Map<string, Set<string>>();
  for (const { links = {} } of entries) {
    for (const [field, targets] of Object.entries(links)) {
      const kind = fields.get(field)?.link?.kind;
      if (!kind) continue;
      const some = outside.get(kind) ?? new Set();
      outside.set(kind, some);
      for (const id of targets) if (!ids.has(id)) some.add(id);
    }
  }
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM base_entry WHERE id = ANY ($1::uuid[])",
    [[...(outside.get("entry") ?? [])]],
  );
  const titles = await selectTitles(
    client,
    baseId,
    (["task", "project", "page"] as const).flatMap((kind) =>
      Array.from(outside.get(kind) ?? [], (id) => ({ kind, id })),
    ),
  );
  return new Set([
    ...rows.map(({ id }) => id),
    // Without a title it was deleted for good.
    ...titles.flatMap(({ id, title }) => (title === null ? [] : id)),
  ]);
}

/**
 * Writes entries and tells their ids. A value that the base refuses stays out, such as a link to something that has just
 * been deleted, and the rest of its entry comes.
 */
async function write(
  { client, baseId }: Into,
  tableId: string,
  inputs: Input[],
): Promise<string[]> {
  const ids: string[] = [];
  let open = inputs.map((input, i) => ({ input, i }));
  while (open.length > 0) {
    const written = await writeEntries(
      ...([client, baseId, tableId] as const),
      open.map(
        ({ input }) => input as Parameters<typeof writeEntries>[3][number],
      ),
    );
    if (written.status !== "written") {
      throw new Error(`The entries were not written: ${written.status}`);
    }
    open = open.filter(({ input, i }, n) => {
      const result = written.results[n]!;
      if ("id" in result) {
        ids[i] = result.id;
        return false;
      }
      if (result.status === "invalid_value" && result.fieldId in input.values) {
        delete input.values[result.fieldId];
      } else if (result.status === "invalid_description") {
        delete input.description;
      } else throw new Error(`An entry was not written: ${result.status}`);
      return true;
    });
  }
  return ids;
}
