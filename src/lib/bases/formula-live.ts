import type { PoolClient } from "pg";
import type { EntryField } from "./entry";
import type { CheckedCondition, CheckedFilter } from "./entry-filter";
import type { PlannedField } from "./formula-plan";
import {
  EntrySources,
  Pace,
  readsOf,
  TooSlow,
  type Roots,
  type SourceReads,
} from "./formula-sources";
import {
  calculateEntry,
  loadFormulas,
  type EntryResults,
} from "./formula-values";

/**
 * Formulas that read other entries or the time. Nothing keeps their results: they are calculated for whoever
 * reads, with the rights of that account at every base on the way. To filter, order, group and summarize by
 * them the results for the whole table go to the database, see app.base_linked_values_sql.
 */

/** What one query spends on a whole table at most, reading what the formulas read included. */
const TABLE_MS = 10_000;
/** What an answer spends on reading for its own entries, and then on calculating them. */
const READ_MS = 10_000;
const ENTRIES_MS = 1000;
/** Of all texts among the results, which go to the database in one piece. */
const MAX_CHARACTERS = 50_000_000;

/** Field id to entry id to value, null where that is not available. */
type ResultSets = Record<string, Record<string, unknown>>;

/** What the queries of one request have in common, so that they agree and nothing is calculated twice. */
export type FormulaReading = {
  /** What NOW and TODAY tell. */
  now: Date;
  /** Fields that other queries of the request need as well. */
  fieldIds: string[];
  sets: Map<string, Promise<ResultSets>>;
  /** Of loadReachable, by table. */
  reachable: Map<string, Promise<PlannedField[]>>;
};
export const startReading = (
  fieldIds: string[] = [],
  now = new Date(),
): FormulaReading => ({
  now,
  fieldIds,
  sets: new Map(),
  reachable: new Map(),
});

/** The value that the first query of the request asks for, for all of them. */
function once<T>(
  known: Map<string, Promise<T>>,
  key: string,
  load: () => Promise<T>,
): Promise<T> {
  const found = known.get(key) ?? load();
  known.set(key, found);
  return found;
}

/** Whether it is calculated here. A hidden one has no result, and nothing to calculate. */
export const isLive = ({ type, result, kept }: EntryField) =>
  type === "formula" && !!result && !kept;

/** The fields of all tables that the formulas of this one reach, as the account sees them. */
async function loadReachable(
  client: PoolClient,
  tableId: string,
): Promise<PlannedField[]> {
  const { rows } = await client.query<{ field: PlannedField }>(
    `SELECT f.field FROM app.base_formula_fields(ARRAY(
       WITH used AS (
         SELECT u.used_field_id AS id
           FROM base_field f JOIN base_formula_use u ON u.field_id = f.id WHERE f.table_id = $1)
       SELECT $1::uuid
        UNION SELECT n.table_id FROM used u JOIN base_field n ON n.id = u.id
        UNION SELECT k.target_table_id FROM used u JOIN base_lookup k ON k.field_id = u.id
               WHERE k.target_table_id IS NOT NULL
        UNION SELECT CASE u.id WHEN l.field_id THEN l.target_table_id ELSE l.table_id END
                FROM used u JOIN base_link l ON u.id IN (l.field_id, l.target_field_id)
               WHERE l.target_table_id IS NOT NULL)) f (field)`,
    [tableId],
  );
  return rows.map(({ field }) => field);
}

/** These formulas and those of the same kind that they read, all of one table. */
function withRead(fields: PlannedField[], wanted: string[]): PlannedField[] {
  const byId = new Map(fields.map((field) => [field.id, field]));
  const found = new Set<PlannedField>();
  const add = (id: string) => {
    const field = byId.get(id);
    if (!field?.formula || field.formula.stored || found.has(field)) return;
    found.add(field);
    field.formula.uses.forEach(add);
  };
  wanted.forEach(add);
  return [...found];
}

type LiveCalculation = {
  tableId: string;
  /** Of all tables that the formulas reach. */
  fields: PlannedField[];
  /** As EntrySources takes it. */
  names?: Record<string, string | null>;
  timeZone: string;
  reads: SourceReads;
  /** The ids of the fields. */
  wanted: string[];
  roots: Roots;
  now: Date;
};

/** What a calculation takes for whoever sees the base. Null when the table was deleted since the caller saw it. */
async function databaseOf(client: PoolClient, tableId: string) {
  const { rows } = await client.query<{ timeZone: string }>(
    `SELECT b.time_zone AS "timeZone" FROM base_table t JOIN base b ON b.id = t.base_id WHERE t.id = $1`,
    [tableId],
  );
  return rows[0] && { timeZone: rows[0].timeZone, reads: readsOf(client) };
}

/**
 * The results of the formulas and of those they read, by entry. The entries that it does not reach in
 * calculationMs or with MAX_CHARACTERS are missing, but never the first one. Throws TooSlow when until is over.
 */
async function calculateLive(
  {
    tableId,
    fields,
    names,
    timeZone,
    reads,
    wanted,
    roots,
    now,
  }: LiveCalculation,
  until: number,
  calculationMs = Infinity,
): Promise<{ isAll: boolean; results: Map<string, EntryResults> }> {
  const pace = new Pace(until);
  const at = { now, timeZone };
  const formulas = loadFormulas({ fields, tableId }, withRead(fields, wanted));
  const sources = new EntrySources(reads, fields, pace, names);
  const ids = await sources.load(tableId, formulas, roots);
  const end = performance.now() + calculationMs;
  const results = new Map<string, EntryResults>();
  let characters = 0;
  for (const id of ids) {
    const isOver = characters > MAX_CHARACTERS || performance.now() >= end;
    if (results.size > 0 && isOver) break;
    if (pace.isDue()) await pace.rest();
    const found = calculateEntry(id, formulas, sources.read, at);
    results.set(id, found);
    for (const value of Object.values(found.values).flat()) {
      if (typeof value === "string") characters += value.length;
    }
  }
  return { isAll: results.size === ids.length, results };
}

/** For the entries of an answer, empty when reading alone takes too long. */
export async function calculateForEntries(
  client: PoolClient,
  tableId: string,
  wanted: string[],
  entryIds: string[],
  { now, reachable }: Pick<FormulaReading, "now" | "reachable">,
): Promise<Map<string, EntryResults>> {
  if (wanted.length === 0) return new Map();
  const id = tableId.toLowerCase();
  const fields = await once(reachable, id, () => loadReachable(client, id));
  const database = await databaseOf(client, id);
  if (!database) return new Map();
  return calculateInTime({
    ...{ ...database, tableId: id, fields, wanted, now },
    roots: { ids: entryIds },
  });
}

/** The results by entry that an answer gets of its formulas, of none when reading alone takes too long. */
export async function calculateInTime(
  calculation: LiveCalculation,
): Promise<Map<string, EntryResults>> {
  try {
    const until = performance.now() + READ_MS;
    return (await calculateLive(calculation, until, ENTRIES_MS)).results;
  } catch (error) {
    if (error instanceof TooSlow) return new Map();
    throw error;
  }
}

/** The part of a filter that all entries have to meet and that needs none of these fields. */
function without(filter: CheckedFilter, ids: ReadonlySet<string>) {
  const isFree = (
    part: CheckedCondition | { conditions: CheckedCondition[] },
  ) =>
    ("conditions" in part ? part.conditions : [part]).every(
      ({ field }) => !ids.has(field),
    );
  if (Array.isArray(filter)) return filter.filter(isFree);
  return filter.match === "all"
    ? { ...filter, conditions: filter.conditions.filter(isFree) }
    : [];
}

/**
 * What a query needs that names these fields: the results of the formulas among them for every entry that
 * the rest of its filter finds. Undefined without any such formula. Throws TooSlow.
 */
export async function loadResultSets(
  client: PoolClient,
  tableId: string,
  fields: EntryField[],
  named: string[],
  filter: CheckedFilter,
  reading: FormulaReading,
): Promise<ResultSets | undefined> {
  const live = new Set(fields.filter(isLive).map(({ id }) => id));
  const needed = (ids: string[]) => ids.filter((id) => live.has(id));
  if (needed(named).length === 0) return undefined;
  const wanted = [...new Set(needed([...named, ...reading.fieldIds]))].sort();
  const roots = { filter: without(filter, live) };
  const id = tableId.toLowerCase();
  return once(reading.sets, JSON.stringify([id, wanted, roots]), () =>
    calculateSets(client, id, wanted, roots, reading),
  );
}

async function calculateSets(
  client: PoolClient,
  tableId: string,
  wanted: string[],
  roots: Roots,
  { now, reachable }: FormulaReading,
): Promise<ResultSets> {
  const until = performance.now() + TABLE_MS;
  const fields = await once(reachable, tableId, () =>
    loadReachable(client, tableId),
  );
  const database = await databaseOf(client, tableId);
  if (!database) return Object.fromEntries(wanted.map((id) => [id, {}]));
  const { results, isAll } = await calculateLive(
    { ...database, tableId, fields, wanted, roots, now },
    until,
  );
  if (!isAll) throw new TooSlow();
  const sets: ResultSets = {};
  for (const fieldId of wanted) {
    const set: ResultSets[string] = (sets[fieldId] = {});
    for (const [id, { values, unavailable }] of results) {
      const value = values[fieldId];
      if (value !== undefined) set[id] = value;
      else if (unavailable?.includes(fieldId)) set[id] = null;
    }
  }
  return sets;
}
