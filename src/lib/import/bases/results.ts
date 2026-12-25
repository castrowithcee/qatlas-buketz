import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { loadShape, type EntryShape } from "@/lib/bases/entry";
import { startReading } from "@/lib/bases/formula-live";
import { addFormulas } from "@/lib/bases/formula-results";
import { hasOptions } from "@/lib/fields/value";
import type { ImportJob } from "../job";
import { textOf, type Exception } from "./compare";
import type { BaseComparison, ComparedBaseItem } from "./comparison";
import { isEmpty, keyOf, valuesOf } from "./format";
import { whileCurrent } from "./job";
import type { BasePlan, FieldPlan } from "./mapping";

/**
 * Whether the formulas of the base result in what the source says. Only where nothing but the entries decides about
 * that, and all that a formula reads has come: a difference is told, and nothing is ever written because of it.
 */

/** A formula whose results can be compared. */
type Comparable = {
  field: FieldPlan;
  /** Ids in the source of what it reads, all of it in the entry itself. Null when it reads others. */
  own: ReadonlySet<string> | null;
};

const CHANGING = ["created_at", "updated_at", "created_by", "updated_by"];

/** Whether the field has the same here, so that a formula reads the same from the same values. */
function isSameHere(
  field: FieldPlan,
  calculations: BasePlan["calculations"],
): boolean {
  const { source, type, target, entry, options } = field;
  if (!target || entry.action === "skip") return false;
  if (source.formula != null) {
    // Without a format of its own it shows the one that it is calculated with.
    const formats = [calculations.format(field), source.format ?? null];
    return (
      type === "formula" &&
      !entry.notices.includes("formula_changed") &&
      formats.some((one) => isDeepStrictEqual(one, target.format ?? null))
    );
  }
  // Names of persons are those of their accounts.
  if (type !== source.type || type === "person" || CHANGING.includes(type)) {
    return false;
  }
  if (type === "lookup") {
    const [link, read] = calculations.reads(field);
    const here = target.lookup;
    return (
      !!here?.aggregation &&
      here.aggregation === source.lookup?.aggregation &&
      here.linkFieldId === link?.target?.id &&
      (here.target?.fieldId ?? null) === (read?.target?.id ?? null)
    );
  }
  if (type === "number") {
    const plain = { kind: "plain" };
    return isDeepStrictEqual(source.format ?? plain, target.format ?? plain);
  }
  if (!hasOptions(type)) return true;
  const names = new Map(target.options.map(({ id, name }) => [id, name]));
  return [...options.values()].every(
    ({ source: { name }, entry }) => names.get(entry.target ?? "") === name,
  );
}

export function findComparable(
  { tables, calculations }: Pick<BasePlan, "tables" | "calculations">,
  isSameZone: boolean,
  /** By keyOf(table, field) what did not come at every entry, by keyOf(table) a table that lacks some. */
  lacking: ReadonlySet<string>,
): Map<string, Comparable[]> {
  const found = new Map<string, Comparable[]>();
  /** The field that names the entries a link leads to, undefined unless it is the same as in the source. */
  const namingOf = ({ source }: FieldPlan) => {
    const table = tables.get(source.link?.table ?? "");
    const naming = table?.fields.get(table.source.fields[0]?.id ?? "");
    return naming?.target && naming.target.id === table?.target?.fields[0]?.id
      ? naming
      : undefined;
  };
  const judge = (formula: FieldPlan): Comparable | null => {
    const all = new Set([formula]);
    let crosses = false;
    // A set also yields what is added on the way.
    for (const field of all) {
      if (!isSameHere(field, calculations)) return null;
      const loaded = calculations.formula(field);
      if (field.type === "formula") {
        const isSure =
          loaded && !loaded.usesNow && (isSameZone || !loaded.usesTimeZone);
        if (!isSure) return null;
      }
      if (field.type === "link") {
        crosses = true;
        const naming = namingOf(field);
        if (!naming) return null;
        all.add(naming);
      }
      for (const read of calculations.reads(field)) all.add(read);
    }
    if (!crosses) {
      return {
        field: formula,
        own: new Set(Array.from(all, ({ source }) => source.id)),
      };
    }
    const lacks = [...all].some(
      ({ source, entry }) =>
        lacking.has(keyOf(entry.table!)) ||
        lacking.has(keyOf(entry.table!, source.id)),
    );
    return lacks ? null : { field: formula, own: null };
  };
  for (const { source, fields } of tables.values()) {
    const comparable = [...fields.values()].flatMap((field) =>
      field.type === "formula" ? (judge(field) ?? []) : [],
    );
    if (comparable.length > 0) found.set(source.id, comparable);
  }
  return found;
}

/** What the preview or the execution told of a field, or of a whole entry, for findComparable. */
async function selectLacking(
  client: PoolClient,
  importId: string,
): Promise<Set<string>> {
  const { rows } = await client.query<{ table: string; field: string | null }>(
    `SELECT DISTINCT i.origin_table AS "table", x.field
       FROM base_import_item i CROSS JOIN LATERAL (
         SELECT e.one ->> 'field' FROM jsonb_array_elements(i.result -> 'exceptions') e (one)
          -- With some left out any field may lack something, so the whole entry counts.
          WHERE e.one ->> 'field' IS NOT NULL OR e.one ->> 'reason' = 'more_exceptions'
         UNION ALL
         SELECT c.one ->> 'field' FROM jsonb_array_elements(i.result -> 'changes') c (one)
          WHERE i.executed = 'unchanged' AND c.one ->> 'field' IS NOT NULL
         UNION ALL
         SELECT p.one ->> 'field' FROM jsonb_array_elements(i.problems) p (one)
         UNION ALL
         SELECT NULL WHERE i.executed IN ('rejected', 'skipped')) x (field)
      WHERE i.import_id = $1`,
    [importId],
  );
  return new Set(
    rows.map(({ table, field }) =>
      field === null ? keyOf(table) : keyOf(table, field),
    ),
  );
}

export type ComparedResults = {
  compared: number;
  /** By the number of the entry. */
  different: Map<number, Exception[]>;
};
export type CompareResults = (
  client: PoolClient,
  items: readonly ComparedBaseItem[],
) => Promise<ComparedResults>;

/** Null when the import no longer waits for this job. */
export async function startResults(
  job: ImportJob,
  { plan, context, structure }: BaseComparison,
): Promise<CompareResults | null> {
  const hasFormulas = [...plan.tables.values()].some(({ fields }) =>
    [...fields.values()].some(({ type }) => type === "formula"),
  );
  const comparable = hasFormulas
    ? await whileCurrent(job, async (client, { baseId }) => {
        const { rows } = await client.query<{ zone: string }>(
          "SELECT time_zone AS zone FROM base WHERE id = $1",
          [baseId],
        );
        return findComparable(
          plan,
          rows[0]!.zone === structure.base.timeZone,
          await selectLacking(client, job.importId),
        );
      })
    : new Map<string, Comparable[]>();
  if (!comparable) return null;
  const reading = startReading();
  const shapes = new Map<string, EntryShape>();
  return async (client, items) => {
    const found: ComparedResults = { compared: 0, different: new Map() };
    const table = plan.tables.get(items[0]!.table)!;
    const formulas = comparable.get(items[0]!.table) ?? [];
    const tableId = table.target?.id;
    if (formulas.length === 0 || !tableId) return found;
    const shape = shapes.get(tableId) ?? (await loadShape(client, tableId));
    shapes.set(tableId, shape);
    const there = items.filter(({ current }) => current);
    const read = await addFormulas(
      client,
      tableId,
      shape,
      there.map(({ current }) => ({
        ...{ id: current!.id, version: current!.version },
        ...{ tableId, name: null, values: {} },
      })),
      new Set(formulas.map(({ field }) => field.target!.id)),
      reading,
    );
    there.forEach(({ number, data, exceptions, changes }, i) => {
      const { values, formulas: told = {} } = read[i]!;
      const lacking = new Set(
        [...exceptions, ...changes].map(({ field }) => field),
      );
      const named = valuesOf(data);
      const isCut = exceptions.some((e) => e.reason === "more_exceptions");
      for (const { field, own } of formulas) {
        const { source, target } = field;
        const raw = named.get(source.id);
        if (raw === undefined) continue;
        if (own && (isCut || [...own].some((id) => lacking.has(id)))) continue;
        const problem = told[target!.id];
        // Only that it has no value for the moment, or that it takes too long.
        if (
          problem &&
          (problem.status !== "error" || problem.code === "limit")
        ) {
          continue;
        }
        found.compared += 1;
        const value = values[target!.id] ?? null;
        const isSame =
          !problem &&
          (isEmpty(raw) ? value === null : isDeepStrictEqual(raw, value));
        if (isSame) continue;
        const all = found.different.get(number) ?? [];
        all.push({
          ...{ field: source.id, reason: "other_result" },
          message: problem ? problem.message : null,
          value: textOf(field, raw, context).slice(0, 200).toWellFormed(),
        });
        found.different.set(number, all);
      }
    });
    return found;
  };
}
