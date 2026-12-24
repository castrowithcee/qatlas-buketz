import type { PoolClient } from "pg";
import { enqueueAfterChange } from "@/lib/jobs";
import type { BaseEntry, EntryShape } from "./entry";
import {
  calculateEntries,
  type EntryResults,
  type FormulaProblem,
  type FormulaSources,
} from "./formula-values";

/**
 * Results of formulas in the database. They are calculated where entries are written, by
 * calculateWritten, and by the worker for whole tables, see formula-job.ts. An entry that waits for
 * that is calculated anew for whoever reads it, so what is told of an entry is always right. Filters,
 * orders, groups and summaries take what is kept.
 */

/** What one call spends on formulas, so that a costly one holds up nobody. */
const BUDGET_MS = 1000;

const selectSources = async (
  client: PoolClient,
  entryIds: string[],
  held: boolean,
): Promise<FormulaSources[]> => {
  const { rows } = await client.query<{ sources: FormulaSources }>(
    "SELECT s.sources FROM app.base_formula_sources($1::uuid[], $2) s (sources)",
    [entryIds, held],
  );
  return rows.map(({ sources }) => sources);
};

/** The worker calculates the entries of a table that wait. */
export const FORMULA_JOB = "bases.calculate";
/** Has it go on some time from now, as "10 seconds". */
export const queueCalculation = (
  client: Pick<PoolClient, "query">,
  tableId: string,
  after: string,
) =>
  enqueueAfterChange(
    client,
    FORMULA_JOB,
    tableId,
    { tableId },
    { after, latest: after },
  );

/**
 * Calculates entries that the transaction has just written, with those at the other ends of links, whose
 * formulas can read when and by whom they were changed. Call it before the changes are recorded.
 */
export async function calculateWritten(client: PoolClient, entryIds: string[]) {
  for (const { tableId, isAll } of await calculateAndKeep(client, entryIds)) {
    if (!isAll) await queueCalculation(client, tableId, "0 seconds");
  }
}

/**
 * Calculates entries that the transaction has locked, of any tables, and keeps the results. Those that
 * it does not reach in time still wait then.
 */
export async function calculateAndKeep(
  client: PoolClient,
  entryIds: string[],
  budget = BUDGET_MS,
): Promise<{ tableId: string; results: EntryResults[]; isAll: boolean }[]> {
  if (entryIds.length === 0) return [];
  const all = await selectSources(client, entryIds, true);
  const until = performance.now() + budget;
  const kept = [];
  for (const sources of all) {
    const { tableId, revision, entries } = sources;
    const results = await calculateEntries(sources, until);
    if (results.length > 0) {
      await client.query(
        "SELECT app.keep_base_results($1, $2, $3::jsonb) AS written",
        [tableId, revision, JSON.stringify(results)],
      );
    }
    kept.push({ tableId, results, isAll: results.length === entries.length });
  }
  return kept;
}

/** Why a formula has no value at an entry although that is not empty. */
export type BaseEntryFormula =
  | ({ status: "error" } & FormulaProblem)
  /** Nobody has calculated it yet, or it takes too long for now. */
  | { status: "not_calculated" };

/** Adds the values of the formulas among the wanted fields, or of all. */
export async function addFormulas(
  client: PoolClient,
  { fields }: EntryShape,
  entries: BaseEntry[],
  wanted?: ReadonlySet<string>,
): Promise<BaseEntry[]> {
  const formulas = fields.filter(
    ({ id, type }) => type === "formula" && (!wanted || wanted.has(id)),
  );
  if (formulas.length === 0 || entries.length === 0) return entries;
  const kept = formulas.filter(({ result }) => result).map(({ id }) => id);
  const results = await selectResults(client, entries, kept);
  return entries.map((entry) => {
    const found = results.get(entry.id);
    const values = { ...entry.values };
    const told: Record<string, BaseEntryFormula> = {};
    for (const { id, result } of formulas) {
      const problem = found?.errors?.[id];
      const value = found?.values[id];
      if (!result || !found) told[id] = { status: "not_calculated" };
      else if (problem) told[id] = { status: "error", ...problem };
      else if (value !== undefined) values[id] = value;
    }
    return { ...entry, values, formulas: told };
  });
}

/** Of kept formulas, for the entries that could be calculated. */
async function selectResults(
  client: PoolClient,
  entries: BaseEntry[],
  fieldIds: string[],
): Promise<Map<string, Omit<EntryResults, "id">>> {
  if (fieldIds.length === 0) return new Map();
  const { rows } = await client.query<EntryResults & { waits: boolean }>(
    `SELECT e.id, e.formula_revision < t.formula_revision AS waits, e.formula_errors AS errors,
            (SELECT COALESCE(jsonb_object_agg(f.id, e.doc -> f.id), '{}')
               FROM unnest($2::text[]) f (id) WHERE e.doc ? f.id) AS values
       FROM base_entry e JOIN base_table t ON t.id = e.table_id WHERE e.id = ANY ($1::uuid[])`,
    [entries.map(({ id }) => id), fieldIds],
  );
  const found = new Map<string, Omit<EntryResults, "id">>(
    rows.flatMap(({ id, waits, ...results }) => (waits ? [] : [[id, results]])),
  );
  const waiting = rows.filter(({ waits }) => waits).map(({ id }) => id);
  if (waiting.length === 0) return found;
  const all = await selectSources(client, waiting, false);
  const until = performance.now() + BUDGET_MS;
  for (const sources of all) {
    for (const { id, ...results } of await calculateEntries(sources, until)) {
      found.set(id, results);
    }
  }
  return found;
}
