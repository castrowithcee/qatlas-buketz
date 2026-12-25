import type { PoolClient } from "pg";
import { readAuthEnv } from "@/lib/auth/config";
import {
  addLinked,
  ENTRY_COLUMNS,
  loadShape,
  selectEntryFiles,
  toEntry,
  withoutPending,
  type EntryRow,
} from "@/lib/bases/entry";
import { addDescriptions } from "@/lib/bases/entry-descriptions";
import type { ImportJob } from "../job";
import { loadBaseTargets } from "./assign";
import {
  compareEntry,
  valueContext,
  type ComparedEntry,
  type CurrentEntry,
  type LinkedEntry,
  type ValueContext,
} from "./compare";
import { filesInDescription } from "./descriptions";
import { resolveFiles } from "./files";
import {
  keyOf,
  linkEnds,
  valuesOf,
  type BaseStructure,
  type LinkEnd,
  type SourceEntry,
} from "./format";
import { selectBaseMapping, whileCurrent, type ImportBase } from "./job";
import { resolveBaseMapping, type BasePlan, type TablePlan } from "./mapping";

/**
 * How the uploaded entries compare with those in the base. Reads only what a part of them needs, so
 * that a large base takes no more memory than a small one.
 */

/** Entries per transaction. */
export const COMPARED = 200;

export type ComparedBaseItem = ComparedEntry & {
  number: number;
  /** Id of its table in the source. */
  table: string;
  data: SourceEntry;
  /** Null for one that is not in the base. */
  version: number | null;
  current: CurrentEntry | null;
  /** What it is linked with in the source, as in compareEntry. */
  linked: ReadonlyMap<string, LinkedEntry[]>;
};
type UploadedItem = Pick<ComparedBaseItem, "number" | "table" | "data">;
export type BaseComparison = {
  plan: BasePlan;
  context: ValueContext;
  structure: BaseStructure;
  /** Ids of the files that the entries compared so far name where files can come. */
  namedFiles: ReadonlySet<string>;
  /** Compares entries of one table, a few hundred at most. */
  compare: (
    client: PoolClient,
    base: ImportBase,
    items: UploadedItem[],
  ) => Promise<ComparedBaseItem[]>;
  /** Compares the entries after the given number, COMPARED at most and those of one table. */
  next: (
    client: PoolClient,
    base: ImportBase,
    after: number,
  ) => Promise<ComparedBaseItem[]>;
};

/** Null when the import no longer waits for this job. */
export async function startBaseComparison(
  job: ImportJob,
): Promise<BaseComparison | null> {
  const start = await whileCurrent(job, async (client) => {
    const stored = (await selectBaseMapping(client, job.importId))!;
    return {
      stored,
      plan: resolveBaseMapping(
        stored.structure,
        stored.decisions,
        await loadBaseTargets(client, job.actor, stored),
      ),
    };
  });
  if (!start) return null;
  const { plan, stored } = start;
  const { structure } = stored;
  const ends = linkEnds(structure.tables);
  const context = {
    ...valueContext(plan, structure),
    instance: readAuthEnv().publicUrl,
  };
  const filesById = new Map(structure.files.map((file) => [file.id, file]));
  const namedFiles = new Set<string>();

  const compare: BaseComparison["compare"] = async (client, base, items) => {
    if (items.length === 0) return [];
    const table = plan.tables.get(items[0]!.table)!;
    if (table.entry.action === "skip") {
      return items.map((item) => ({ ...item, ...SKIPPED, values: new Map() }));
    }
    const { known, trashed } = await selectKnownEntries(
      client,
      base,
      table,
      items.map(({ data }) => data.id),
    );
    const current = await selectCurrent(
      client,
      table,
      [...known.values()],
      items.some(({ data }) => data.attachments),
    );
    const named =
      filesById.size === 0
        ? []
        : [...new Set(items.flatMap(({ data }) => filesOf(table, data)))];
    for (const id of named) namedFiles.add(id);
    const described =
      filesById.size === 0
        ? []
        : items.flatMap(({ data }) =>
            filesInDescription(data.description ?? ""),
          );
    const files = await resolveFiles(
      client,
      base,
      structure,
      [...new Set([...named, ...described])].flatMap(
        (id) => filesById.get(id) ?? [],
      ),
    );
    const links = await selectLinked(client, base, job.importId, {
      plan,
      table,
      ends,
      ids: items.map(({ data }) => data.id),
    });
    return items.map((item) => {
      const { number, data } = item;
      if (trashed.has(data.id)) {
        return {
          ...item,
          ...SKIPPED,
          exceptions: [IN_TRASH],
          values: new Map(),
        };
      }
      const entry = current.get(known.get(data.id) ?? "") ?? null;
      const linked = new Map<string, LinkedEntry[]>();
      for (const id of valuesOf(data).keys()) {
        const found = links.get(keyOf(id, data.id));
        if (found) linked.set(id, found);
      }
      return {
        number,
        table: table.source.id,
        data,
        version: entry?.version ?? null,
        current: entry,
        linked,
        ...compareEntry(table, data, entry, linked, context, files),
      };
    });
  };
  const next: BaseComparison["next"] = async (client, base, after) => {
    const { rows } = await client.query<UploadedItem>(
      `SELECT number, origin_table AS "table", data FROM base_import_item
        WHERE import_id = $1 AND number > $2 ORDER BY number LIMIT $3`,
      [job.importId, after, COMPARED],
    );
    return compare(client, base, ofOneTable(rows));
  };
  return { plan, context, structure, namedFiles, compare, next };
}

/** The ids of the files that an entry names in the fields that take files, and of those attached to it. */
export const filesOf = ({ fields }: TablePlan, data: SourceEntry): string[] => {
  const named = valuesOf(data);
  const ids = [...fields.values()].flatMap(({ source, entry, type }) =>
    type === "file" && entry.action !== "skip"
      ? [named.get(source.id)].flat()
      : [],
  );
  return [...ids, ...(data.attachments?.files ?? [])].filter(
    (id) => typeof id === "string",
  );
};

/** The first ones, as far as they belong to the same table. */
export const ofOneTable = <T extends { table: string }>(items: T[]): T[] =>
  items.filter(({ table }) => table === items[0]!.table);

const SKIPPED = {
  entryId: null,
  outcome: "skipped" as const,
  changes: [],
  exceptions: [],
  version: null,
  current: null,
  linked: new Map<string, LinkedEntry[]>(),
};

const IN_TRASH: ComparedEntry["exceptions"][number] = {
  field: null,
  reason: "in_trash",
  message: null,
  value: null,
};

/**
 * The entries that earlier imports made of these ids, as long as they are in the table, and those ids
 * whose entry is in the trash.
 */
async function selectKnownEntries(
  client: PoolClient,
  { baseId, source }: ImportBase,
  { source: { id: table }, target }: TablePlan,
  ids: string[],
): Promise<{ known: Map<string, string>; trashed: Set<string> }> {
  if (!target || ids.length === 0) {
    return { known: new Map(), trashed: new Set() };
  }
  // Without a join: with outdated statistics the planner compares every origin with every entry.
  const { rows } = await client.query<{ originId: string; entryId: string }>(
    `SELECT origin_id AS "originId", entry_id AS "entryId" FROM base_import_origin
      WHERE base_id = $1 AND source = $2 AND kind = 'entry' AND origin_table = $3
        AND origin_field = '' AND origin_id = ANY ($4::text[])`,
    [baseId, source, table, ids],
  );
  if (rows.length === 0) return { known: new Map(), trashed: new Set() };
  const entries = await client.query<{ id: string; tableId: string }>(
    `SELECT id, table_id AS "tableId" FROM base_entry WHERE id = ANY ($1::uuid[])`,
    [rows.map(({ entryId }) => entryId)],
  );
  const there = new Set(
    entries.rows.flatMap(({ id, tableId }) =>
      tableId === target.id ? id : [],
    ),
  );
  const away = rows.filter(({ entryId }) => !there.has(entryId));
  const deleted = new Set<string>();
  if (away.length > 0) {
    const found = await client.query<{ id: string }>(
      "SELECT id FROM app.trashed_base_entries($1, $2::uuid[]) t (id)",
      [target.id, away.map(({ entryId }) => entryId)],
    );
    for (const { id } of found.rows) deleted.add(id);
  }
  return {
    known: new Map(
      rows.flatMap(({ originId, entryId }) =>
        there.has(entryId) ? [[originId, entryId]] : [],
      ),
    ),
    trashed: new Set(
      away.flatMap(({ originId, entryId }) =>
        deleted.has(entryId) ? originId : [],
      ),
    ),
  };
}

async function selectCurrent(
  client: PoolClient,
  { target, fields }: TablePlan,
  ids: string[],
  withAttachments: boolean,
): Promise<Map<string, CurrentEntry>> {
  if (!target || ids.length === 0) return new Map();
  const { rows } = await client.query<EntryRow>(
    `SELECT e.table_id AS "tableId", ${ENTRY_COLUMNS}
       FROM base_entry e WHERE e.id = ANY ($1::uuid[])`,
    [ids],
  );
  const shape = await loadShape(client, target.id);
  // The values of lookups are nothing to compare.
  const lists = new Set(
    [...fields.values()].flatMap(({ type, target: field }) =>
      (type === "link" || type === "file") && field ? field.id : [],
    ),
  );
  const entries = await addLinked(
    client,
    target.id,
    shape,
    (await withoutPending(client, shape, rows)).map((row) =>
      toEntry(row, shape),
    ),
    lists,
  );
  const described = await addDescriptions(client, entries);
  if (!withAttachments) {
    return new Map(described.map((entry) => [entry.id, entry]));
  }
  const attached = new Map(
    (await selectEntryFiles(client, target.id, ids, null)).map(
      ({ entryId, files }) => [entryId, files.map(({ id }) => id)],
    ),
  );
  return new Map(
    described.map((entry) => [
      entry.id,
      { ...entry, attachments: attached.get(entry.id) ?? [] },
    ]),
  );
}

/**
 * What the entries are linked with in each link field, by keyOf(field, entry) and in the order that
 * the entry gives them. A link that only the other end names comes last.
 */
async function selectLinked(
  client: PoolClient,
  base: ImportBase,
  importId: string,
  {
    plan,
    table,
    ends,
    ids,
  }: {
    plan: BasePlan;
    table: TablePlan;
    ends: ReadonlyMap<string, LinkEnd>;
    ids: string[];
  },
): Promise<Map<string, LinkedEntry[]>> {
  const linked = new Map<string, LinkedEntry[]>();
  for (const { source, entry, type, target } of table.fields.values()) {
    const end = ends.get(keyOf(table.source.id, source.id));
    if (!end || entry.action === "skip" || type !== "link") continue;
    const [own, other, place] = end.outgoing
      ? ["from_id", "to_id", "position"]
      : ["to_id", "from_id", "target_position"];
    const { rows } = await client.query<{ id: string; other: string }>(
      `SELECT ${own} AS id, ${other} AS other FROM base_import_link
        WHERE import_id = $1 AND field = $2 AND ${own} = ANY ($3::text[])
        ORDER BY ${own}, ${place} NULLS LAST, ${other}`,
      [importId, end.link, ids],
    );
    if (rows.length === 0) continue;
    const others = [...new Set(rows.map((row) => row.other))];
    const to = plan.tables.get(end.table)!;
    const { known, trashed } = await selectKnownEntries(
      client,
      base,
      to,
      others,
    );
    const uploaded = await client.query<{ id: string }>(
      `SELECT origin_id AS id FROM base_import_item
        WHERE import_id = $1 AND origin_table = $2 AND origin_id = ANY ($3::text[])`,
      [importId, end.table, others],
    );
    const coming = new Set(uploaded.rows.map(({ id }) => id));
    // One of a base that is there already may differ from what the source says of it.
    const otherField = target?.link?.otherSideId;
    const otherMultiple = otherField
      ? (to.target?.fields.find(({ id }) => id === otherField)?.link
          ?.multiple ?? true)
      : end.otherMultiple;
    const taken = otherMultiple
      ? new Set<string>()
      : await selectTaken(client, importId, end, others);
    for (const { id, other: originId } of rows) {
      const entryId = known.get(originId) ?? null;
      const key = keyOf(source.id, id);
      const found = linked.get(key) ?? [];
      found.push({
        originId,
        entryId,
        state: taken.has(originId)
          ? "taken"
          : entryId || (coming.has(originId) && !trashed.has(originId))
            ? "ok"
            : "missing",
      });
      linked.set(key, found);
    }
  }
  return linked;
}

/** Those that several entries of the source name, although each takes only one. */
async function selectTaken(
  client: PoolClient,
  importId: string,
  end: LinkEnd,
  others: string[],
): Promise<Set<string>> {
  const column = end.outgoing ? "to_id" : "from_id";
  const { rows } = await client.query<{ id: string }>(
    `SELECT ${column} AS id FROM base_import_link
      WHERE import_id = $1 AND field = $2 AND ${column} = ANY ($3::text[])
      GROUP BY ${column} HAVING count(*) > 1`,
    [importId, end.link, others],
  );
  return new Set(rows.map(({ id }) => id));
}
