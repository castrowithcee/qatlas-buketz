import { setImmediate } from "node:timers/promises";
import { Decimal } from "decimal.js";
import {
  calculateFormula,
  loadFormula,
  orderCalculations,
  withFormat,
  type Formula,
  type FormulaError,
  type FormulaContext,
  type FormulaErrorCode,
  type FormulaInput,
  type FormulaOutput,
  type FormulaType,
  UNAVAILABLE,
} from "@/lib/formulas";
import type { FieldValues } from "@/lib/fields/values";
import { isPercentResult, schemaOf, type PlannedField } from "./formula-plan";

/**
 * The values of formulas from those of the fields that they read, the same whether they are kept or
 * calculated while reading. Without database access: what kept ones need comes from
 * app.base_formula_sources, for all others see formula-live.ts.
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
  /** By entry, the fields whose value is still to be converted to their type. Null while none is converted. */
  pending?: Record<string, string[]> | null;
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
  /**
   * The formulas that depend on something the account may not see, missing without any. Of kept ones those
   * that read a value which is still to be converted.
   */
  unavailable?: string[];
};

/** A formula can bring its own text to this. */
const MAX_MESSAGE_LENGTH = 500;
/** What other requests of the process wait at most, unless a single formula takes longer. */
export const SLICE_MS = 20;

/** A result of a formula itself or why it has none. */
type Outcome =
  | { value: FormulaOutput }
  | { problem: FormulaProblem }
  | { isUnavailable: true };
export type LoadedFormula = { id: string; type: FormulaType | null } & (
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
  const kept = sources.fields.filter(({ formula }) => formula?.stored);
  const formulas = loadFormulas(sources, kept);
  const fields = new Map(sources.fields.map((field) => [field.id, field]));
  // No kept formula asks for the time.
  const at = { now: new Date(0), timeZone: sources.timeZone };
  const done: EntryResults[] = [];
  let slice = performance.now();
  for (const entry of sources.entries) {
    const now = performance.now();
    if (done.length > 0 && now >= until) break;
    if (now - slice > SLICE_MS) {
      await setImmediate();
      slice = performance.now();
    }
    const pending = sources.pending?.[entry.id];
    const read = (_id: string, fieldId: string) => {
      if (pending?.includes(fieldId)) return UNAVAILABLE;
      const field = fields.get(fieldId)!;
      return ownValue(field, storedValue(field, entry), sources);
    };
    const results = calculateEntry(entry.id, formulas, read, at);
    if (results.unavailable && !pending) {
      throw new Error("A kept formula reads nothing that could be hidden");
    }
    done.push(results);
  }
  return done;
}

/** These formulas in the order in which they read each other. fields are all that they read. */
export function loadFormulas(
  { fields, tableId }: Pick<FormulaSources, "fields" | "tableId">,
  formulas: PlannedField[],
): LoadedFormula[] {
  const schema = schemaOf(fields);
  const byId = new Map(formulas.map(({ id, formula }) => [id, formula!]));
  const order = orderCalculations(
    Array.from(byId, ([fieldId, { uses }]) => ({ fieldId, reads: uses })),
  );
  if (!order.ok)
    throw new Error(`The formulas of a table are ${order.problem}`);
  return order.order.map((id): LoadedFormula => {
    const loaded = loadFormula(byId.get(id)!.source, { schema, tableId });
    const type = resultOf(schema.field(id) as PlannedField);
    // Such as after a change of the language itself.
    return loaded.ok
      ? { id, type, formula: loaded.formula }
      : { id, type, problem: toProblem(loaded.errors[0]!) };
  });
}

/** With the format that the field has. */
const resultOf = ({ formula, format }: PlannedField) =>
  withFormat(formula?.result ?? null, format);

const toProblem = ({ code, message }: FormulaError): FormulaProblem => ({
  code,
  message: toStorable(message.slice(0, MAX_MESSAGE_LENGTH)),
});

/** All of the formulas for one entry. read tells the value of every other field, as formulas read it. */
export function calculateEntry(
  entryId: string,
  formulas: LoadedFormula[],
  read: FormulaContext["read"],
  at: Pick<FormulaContext, "now" | "timeZone">,
): EntryResults {
  const outcomes = new Map<string, Outcome>();
  const context: FormulaContext = {
    ...at,
    entryId,
    read(id, fieldId) {
      const outcome = outcomes.get(fieldId);
      if (!outcome) return read(id, fieldId);
      if ("value" in outcome) return outcome.value;
      return "problem" in outcome
        ? { error: outcome.problem.message }
        : UNAVAILABLE;
    },
  };
  const results: EntryResults = { id: entryId, values: {}, errors: null };
  for (const loaded of formulas) {
    const { id, type } = loaded;
    let outcome: Outcome =
      "problem" in loaded
        ? { problem: loaded.problem }
        : calculate(loaded.formula, context);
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
    } else if ("isUnavailable" in outcome) {
      (results.unavailable ??= []).push(id);
    } else if (kept !== null) results.values[id] = kept;
  }
  return results;
}

const TOO_LARGE: FormulaProblem = {
  code: "number_range",
  message: "Das Ergebnis ist zu groß für eine Zahl",
};

function calculate(formula: Formula, context: FormulaContext): Outcome {
  const result = calculateFormula(formula, context);
  switch (result.status) {
    case "value":
      return { value: each(result.value, toStorable) };
    case "error":
      return { problem: toProblem(result.error) };
    case "unavailable":
      return { isUnavailable: true };
  }
}

function storedValue(
  { id, type }: PlannedField,
  { values, ...entry }: SourceEntry,
): unknown {
  switch (type) {
    case "created_at":
      return entry.createdAt;
    case "updated_at":
      return entry.updatedAt;
    case "created_by":
      return entry.createdBy;
    case "updated_by":
      return entry.updatedBy;
    default:
      return values[id];
  }
}

/** What an entry holds in a field, which is no link or lookup, as formulas read it. */
export function ownValue(
  field: PlannedField,
  value: unknown,
  { options, accounts }: Pick<FormulaSources, "options" | "accounts">,
): FormulaInput {
  if (value === null || value === undefined) return null;
  switch (field.type) {
    case "created_at":
    case "updated_at":
      return new Date(value as string).toISOString();
    case "created_by":
    case "updated_by":
    case "person":
      return accounts[String(value)] ?? null;
    case "single_select":
      return options[String(value)] ?? null;
    case "multi_select":
      return [value].flat().map((one) => options[String(one)] ?? null);
    case "number":
      return field.format?.kind === "percent"
        ? shift(value as number, -2)
        : (value as number);
    // No formula names it, see the check of formulas.
    case "file":
    case "button":
      return null;
    case "formula":
      return isPercentResult(resultOf(field))
        ? each(value as FormulaOutput, (one) => shift(one, -2))
        : (value as FormulaOutput);
    default:
      return value as FormulaInput;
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
export const shift = <T extends Scalar>(value: T, places: number): T =>
  typeof value === "number"
    ? (new Decimal(value).times(new Decimal(10).pow(places)).toNumber() as T)
    : value;

/** Without what PostgreSQL does not store, such as half of a sign that a formula has cut. */
const toStorable = <T extends Scalar>(value: T): T =>
  typeof value === "string"
    ? (value.toWellFormed().replaceAll("\0", "") as T)
    : value;
