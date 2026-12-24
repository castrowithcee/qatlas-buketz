import { setImmediate } from "node:timers/promises";
import { Decimal } from "decimal.js";
import {
  calculateFormula,
  loadFormula,
  orderCalculations,
  withFormat,
  type Formula,
  type FormulaError,
  type FormulaErrorCode,
  type FormulaInput,
  type FormulaOutput,
  type FormulaType,
} from "@/lib/formulas";
import type { FieldValues } from "@/lib/fields/values";
import { isPercentResult, schemaOf, type PlannedField } from "./formula-plan";

/**
 * The values of kept formulas from the fields of their entry, the same whether they are written or
 * read. Without database access: everything comes from app.base_formula_sources.
 */

export type FormulaSources = {
  tableId: string;
  /** What the results count for, see app.base_table.formula_revision. */
  revision: number;
  timeZone: string;
  /** The kept formulas and what they read. */
  fields: PlannedField[];
  /** Names by id, of the options and accounts that the values can name. */
  options: Record<string, string>;
  accounts: Record<string, string>;
  entries: SourceEntry[];
};
type SourceEntry = {
  id: string;
  /** Of the fields that the formulas read, by their id. */
  values: FieldValues;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  updatedBy: string | null;
};

export type FormulaProblem = { code: FormulaErrorCode; message: string };
export type EntryResults = {
  id: string;
  /** By field id, a formula that is not listed is empty or has an error. */
  values: Record<string, NonNullable<FormulaOutput>>;
  /** By field id, null without any. */
  errors: Record<string, FormulaProblem> | null;
};

/** A formula can bring its own text to this. */
const MAX_MESSAGE_LENGTH = 500;
/** What other requests of the process wait at most, unless a single formula takes longer. */
const SLICE_MS = 20;

/** A result of a formula itself or why it has none. */
type Outcome = { value: FormulaOutput } | { problem: FormulaProblem };
type Loaded = { id: string; type: FormulaType | null } & (
  { formula: Formula } | { problem: FormulaProblem }
);

/**
 * Calculates all formulas of one entry after the other. Ends early at the time given, as performance.now
 * tells it, but not before the first one: entries that are missing in the answer were not reached.
 */
export async function calculateEntries(
  sources: FormulaSources,
  until: number,
): Promise<EntryResults[]> {
  const formulas = loadAll(sources);
  const fields = new Map(sources.fields.map((field) => [field.id, field]));
  const done: EntryResults[] = [];
  let slice = performance.now();
  for (const entry of sources.entries) {
    const now = performance.now();
    if (done.length > 0 && now >= until) break;
    if (now - slice > SLICE_MS) {
      await setImmediate();
      slice = performance.now();
    }
    done.push(calculateEntry(entry, formulas, fields, sources));
  }
  return done;
}

/** In the order in which they read each other. */
function loadAll({ fields, tableId }: FormulaSources): Loaded[] {
  const schema = schemaOf(fields);
  const kept = new Map(
    fields.flatMap((field) =>
      field.formula?.stored ? [[field.id, field.formula] as const] : [],
    ),
  );
  const order = orderCalculations(
    Array.from(kept, ([fieldId, { uses }]) => ({ fieldId, reads: uses })),
  );
  if (!order.ok)
    throw new Error(`The formulas of a table are ${order.problem}`);
  return order.order.map((id): Loaded => {
    const loaded = loadFormula(kept.get(id)!.source, { schema, tableId });
    const field = schema.field(id)!;
    const type = withFormat(field.result ?? null, field.format);
    // Such as after a change of the language itself.
    return loaded.ok
      ? { id, type, formula: loaded.formula }
      : { id, type, problem: toProblem(loaded.errors[0]!) };
  });
}

const toProblem = ({ code, message }: FormulaError): FormulaProblem => ({
  code,
  message: toStorable(message.slice(0, MAX_MESSAGE_LENGTH)),
});

function calculateEntry(
  entry: SourceEntry,
  formulas: Loaded[],
  fields: ReadonlyMap<string, PlannedField>,
  sources: FormulaSources,
): EntryResults {
  const outcomes = new Map<string, Outcome>();
  const read = (_entryId: string, fieldId: string): FormulaInput => {
    const outcome = outcomes.get(fieldId);
    if (outcome) {
      return "value" in outcome
        ? outcome.value
        : { error: outcome.problem.message };
    }
    return ownValue(fields.get(fieldId)!, entry, sources);
  };
  const results: EntryResults = { id: entry.id, values: {}, errors: null };
  for (const loaded of formulas) {
    const { id, type } = loaded;
    let outcome: Outcome =
      "problem" in loaded
        ? { problem: loaded.problem }
        : calculate(loaded.formula, entry.id, read, sources.timeZone);
    let kept: FormulaOutput = null;
    if ("value" in outcome) {
      const { value } = outcome;
      kept = isPercentResult(type)
        ? each(value, (one) => shift(one, 2))
        : value;
      const isTooLarge = [kept]
        .flat()
        .some((one) => typeof one === "number" && !Number.isFinite(one));
      if (isTooLarge) outcome = { problem: TOO_LARGE };
    }
    outcomes.set(id, outcome);
    if ("problem" in outcome) {
      results.errors = { ...results.errors, [id]: outcome.problem };
    } else if (kept !== null) results.values[id] = kept;
  }
  return results;
}

const TOO_LARGE: FormulaProblem = {
  code: "number_range",
  message: "Das Ergebnis ist zu groß für eine Zahl",
};

function calculate(
  formula: Formula,
  entryId: string,
  read: (entryId: string, fieldId: string) => FormulaInput,
  timeZone: string,
): Outcome {
  // No kept formula asks for the time.
  const now = new Date(0);
  const result = calculateFormula(formula, { entryId, read, now, timeZone });
  switch (result.status) {
    case "value":
      return { value: each(result.value, toStorable) };
    case "error":
      return { problem: toProblem(result.error) };
    case "unavailable":
      throw new Error("A kept formula reads nothing that could be hidden");
  }
}

/** The value of a field as formulas read it. */
function ownValue(
  { id, type, format }: PlannedField,
  { values, ...entry }: SourceEntry,
  { options, accounts }: FormulaSources,
): FormulaInput {
  const value = values[id] ?? null;
  const account = (accountId: unknown) => accounts[String(accountId)] ?? null;
  switch (type) {
    case "created_at":
      return new Date(entry.createdAt).toISOString();
    case "updated_at":
      return new Date(entry.updatedAt).toISOString();
    case "created_by":
      return account(entry.createdBy);
    case "updated_by":
      return account(entry.updatedBy);
    case "person":
      return account(value);
    case "single_select":
      return options[String(value)] ?? null;
    case "multi_select":
      return [value ?? []].flat().map((one) => options[String(one)] ?? null);
    case "number":
      return format?.kind === "percent" && typeof value === "number"
        ? shift(value, -2)
        : value;
    default:
      return value;
  }
}

type Scalar = string | number | boolean;

function each(
  value: FormulaOutput,
  change: <T extends Scalar>(one: T) => T,
): FormulaOutput {
  if (!Array.isArray(value)) {
    const changed = value === null ? null : change(value);
    return isBlank(changed) ? null : changed;
  }
  const items = value.map(change).filter((one) => !isBlank(one));
  return items.length > 0 ? items : null;
}
const isBlank = (value: Scalar | null) =>
  typeof value === "string" && value.trim() === "";

/** Without the digits that multiplying by 100 would add to 0.07. */
const shift = <T extends Scalar>(value: T, places: number): T =>
  typeof value === "number"
    ? (new Decimal(value).times(new Decimal(10).pow(places)).toNumber() as T)
    : value;

/** Without what PostgreSQL does not store, such as half of a sign that a formula has cut. */
const toStorable = <T extends Scalar>(value: T): T =>
  typeof value === "string"
    ? (value.toWellFormed().replaceAll("\0", "") as T)
    : value;
