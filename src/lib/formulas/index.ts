import { checkSource } from "./check";
import type { FormulaError } from "./errors";
import { calculate, type FormulaContext, type FormulaResult } from "./evaluate";
import type { Expression, FieldUse } from "./expression";
import { MAX_STORED_LENGTH } from "./limits";
import { toPieces, type FormulaPiece } from "./pieces";
import type { FormulaSchema } from "./schema";
import { replaceFields, toDisplay, toStored } from "./stored";
import { scalarToText } from "./text";
import { itemType, publicType, UNKNOWN, type FormulaType } from "./types";
import { fromInput, type FormulaOutput } from "./values";

/**
 * Formulas of bases: read, checked, explained and calculated, without a database and the same in
 * the browser and on the server. A formula is stored with the ids of its fields and shown with
 * their names. No function here throws because of what a formula or its values hold.
 */

/** Where a formula stands. */
export type FormulaPlace = { schema: FormulaSchema; tableId: string };

/** A formula without errors. */
export type Formula = {
  /** With the ids of the fields, to be stored. */
  stored: string;
  /** Null when it depends on something hidden. */
  type: FormulaType | null;
  /** Every field that it can read, link fields on the way included. */
  uses: FieldUse[];
  /** Whether it reads other entries, over links or lookups, and changes with them. */
  crossesEntries: boolean;
  /** Whether the result changes with the time. */
  usesNow: boolean;
  usesTimeZone: boolean;
  /** Whether numbers become text on the way, so that the result changes with their format. */
  writesNumbers: boolean;
  /** For calculateFormula alone. */
  readonly expression: Expression;
};

export type CheckedFormula =
  { ok: true; formula: Formula } | { ok: false; errors: FormulaError[] };

/** Checks what a person or an agent has written, with the names of the fields. */
export const checkFormula = (
  source: string,
  place: FormulaPlace,
): CheckedFormula => check(source, place, false);

/** Loads a stored formula. Its errors are about the stored text, for people check the shown one. */
export const loadFormula = (
  stored: string,
  place: FormulaPlace,
): CheckedFormula => check(stored, place, true);

function check(
  source: string,
  { schema, tableId }: FormulaPlace,
  isStored: boolean,
): CheckedFormula {
  const checked = checkSource(source, schema, tableId, isStored);
  const { root, errors, references } = checked;
  if (!root || errors.length > 0) return { ok: false, errors };
  const { uses, crossesEntries, usesNow, usesTimeZone, writesNumbers } =
    checked;
  const stored = isStored ? source : toStored(source, references);
  if (stored.length > MAX_STORED_LENGTH) {
    const message = "Die Formel verwendet zu viele Felder";
    const { start, end } = root;
    return { ok: false, errors: [{ code: "too_long", start, end, message }] };
  }
  return {
    ok: true,
    formula: {
      stored,
      type: publicType(root.type),
      uses,
      crossesEntries,
      usesNow,
      usesTimeZone,
      writesNumbers,
      expression: root,
    },
  };
}

/** A stored formula as people read and edit it, even when it has errors by now. */
export const showFormula = (
  stored: string,
  { schema, tableId }: FormulaPlace,
): string =>
  toDisplay(
    stored,
    checkSource(stored, schema, tableId, true),
    schema,
    tableId,
  );

/**
 * A stored formula without errors that reads other fields instead. idOf gets every field with the ways
 * over links that lead to its entry, and null from it gives up.
 */
export const copyFormula = (
  stored: string,
  { schema, tableId }: FormulaPlace,
  idOf: (fieldId: string, paths: string[][]) => string | null,
): string | null =>
  replaceFields(
    stored,
    checkSource(stored, schema, tableId, true).references,
    idOf,
  );

/** What the parts of a text are. Together they cover all of it, whatever is wrong with it. */
export const formulaPieces = (
  source: string,
  { schema, tableId }: FormulaPlace,
): FormulaPiece[] =>
  toPieces(
    source,
    checkSource(source, schema, tableId, false),
    schema,
    tableId,
  );

export const calculateFormula = (
  { expression }: Formula,
  context: FormulaContext,
): FormulaResult => calculate(expression, context);

/** A result of a formula of this type as text in German, the way & writes it. */
export function formatFormulaValue(
  value: FormulaOutput,
  type: FormulaType | null,
  timeZone: string,
): string {
  const read = fromInput(value, type ?? UNKNOWN);
  const item = itemType(type ?? UNKNOWN);
  return (Array.isArray(read) ? read : read === null ? [] : [read])
    .map((scalar) => scalarToText(scalar, item, () => timeZone))
    .join(", ");
}

export { FORMULA_FUNCTIONS } from "./functions";
export type {
  FormulaExample,
  FormulaFunction,
  FunctionGroup,
} from "./functions/define";
export { MAX_FORMULA_LENGTH, MAX_STORED_LENGTH } from "./limits";
export {
  orderCalculations,
  type CalculatedField,
  type CalculationOrder,
} from "./order";
export { FormulaSchema, type FormulaField } from "./schema";
export {
  UNAVAILABLE,
  type FormulaEntry,
  type FormulaInput,
  type FormulaOutput,
} from "./values";
export type { FieldUse } from "./expression";
export type {
  FormulaError,
  FormulaErrorCode,
  FormulaSuggestion,
} from "./errors";
export type { FormulaContext, FormulaResult } from "./evaluate";
export type { FieldPiece, FormulaPiece } from "./pieces";
export {
  isNumeric,
  withFormat,
  type FormulaScalarType,
  type FormulaType,
} from "./types";
