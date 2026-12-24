import { expect, it } from "vitest";
import { EXAMPLE_CONTEXT, EXAMPLE_FIELDS, EXAMPLE_TABLE } from "./example";
import {
  calculateFormula,
  checkFormula,
  formulaPieces,
  loadFormula,
  showFormula,
  UNAVAILABLE,
  type FormulaContext,
  type FormulaInput,
  type FormulaOutput,
  type FormulaResult,
  type FormulaType,
} from "./index";
import { RandomFormulas } from "./random";

const SEED = 228;
const FORMULAS = 600;

const place = EXAMPLE_TABLE;
const long = "Äa\u0308 ".repeat(2_000);
/** What a reader can tell, whatever the type of the field is. */
const INPUTS: FormulaInput[] = [
  ...[null, "", " ", "Text", "ß İ Σς", long, "2026-02-30", "2026-03-29"],
  ...["0001-01-01", "9999-12-31", "2026-10-25T01:30:00Z", true, false, 0, -0],
  ...[1, 0.1, -2.5, 1e308, -1e308, 5e-324, NaN, Infinity, 2 ** 53, []],
  { error: "Durch 0 lässt sich nicht teilen" },
  { id: "order-1", name: null },
  [{ id: "order-1", name: "B-1" }, null, "x", 1, [2, "2026-01-01"]],
  ["b", "a", "A"],
  [3, 1, 2],
  Array.from({ length: 300 }, (_, index) => index),
];

/** Whether the value is one of the type, as it can be stored. */
function fits(value: FormulaOutput, type: FormulaType | null): boolean {
  if (value === null || type === null) return true;
  switch (type.kind) {
    case "list":
      return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((item) => fits(item, type.of))
      );
    case "number":
      return Number.isFinite(value) && !Object.is(value, -0);
    case "date":
      return (
        typeof value === "string" &&
        (type.time ? /^\d{4}-.*T.*Z$/ : /^\d{4}-\d\d-\d\d$/).test(value)
      );
    case "text":
      return typeof value === "string" && value.trim() !== "";
    case "boolean":
      return typeof value === "boolean";
  }
}

const withoutPlace = (result: FormulaResult) =>
  result.status === "error"
    ? [result.error.code, result.error.message]
    : result;

/** As expect, which takes most of the time when it is called so often. */
function holds(isTrue: boolean, what: string, ...details: unknown[]) {
  if (!isTrue) throw new Error(`${what} ${JSON.stringify(details)}`);
}
const same = (left: unknown, right: unknown, what: string) =>
  holds(JSON.stringify(left) === JSON.stringify(right), what, left, right);

/** Everything that has to be true of any text. Returns the result of a formula without errors. */
function examine(source: string, random: RandomFormulas): FormulaResult | null {
  const pieces = formulaPieces(source, place);
  const covered = pieces.map(({ start, end }) => source.slice(start, end));
  holds(covered.join("") === source, "The pieces cover something else");
  const checked = checkFormula(source, place);
  if (!checked.ok) {
    holds(checked.errors.length > 0, "Refused without an error");
    for (const error of checked.errors) {
      const { start, end, message, suggestion } = error;
      holds(start >= 0 && start <= end && end <= source.length, "Place", error);
      const text = message + (suggestion?.text ?? "");
      holds(!/undefined|NaN|\[object|null/.test(text), "Message", error);
    }
    return null;
  }
  const { formula } = checked;
  const { type, usesNow, usesTimeZone } = formula;
  const uses = new Set(formula.uses.map(({ fieldId }) => fieldId));
  const calculate = (
    change: Partial<FormulaContext> = {},
    read: (fieldId: string, entryId: string) => FormulaInput = (field, entry) =>
      EXAMPLE_CONTEXT.read(entry, field),
  ) => {
    const result = calculateFormula(formula, {
      ...EXAMPLE_CONTEXT,
      read(entryId, fieldId) {
        holds(uses.has(fieldId), "Not among the uses", fieldId);
        return read(fieldId, entryId);
      },
      ...change,
    });
    if (result.status === "value") {
      holds(fits(result.value, type), "Not of the type", result.value, type);
    } else if (result.status === "error") {
      const { code, start, end } = result.error;
      holds(code !== "type_mismatch", "A type that was not checked");
      holds(start >= 0 && start < end && end <= source.length, "Place", result);
    }
    return result;
  };

  const result = calculate();
  same(calculate(), result, "Not the same again");
  if (!usesNow) {
    const now = new Date("2001-02-03T04:05:06Z");
    same(calculate({ now }), result, "Uses the time");
  }
  if (!usesTimeZone) {
    const timeZone = "Pacific/Kiritimati";
    same(calculate({ timeZone }), result, "Uses the time zone");
  }

  const loaded = loadFormula(formula.stored, place);
  if (!loaded.ok) throw new Error("The stored formula has errors");
  const { formula: again } = loaded;
  same(
    [again.type, again.usesNow, again.usesTimeZone],
    [type, usesNow, usesTimeZone],
    "Loaded as something else",
  );
  same(
    withoutPlace(calculateFormula(again, EXAMPLE_CONTEXT)),
    withoutPlace(result),
    "Calculated differently when loaded",
  );
  const shown = checkFormula(showFormula(formula.stored, place), place);
  same(shown.ok && shown.formula.stored, formula.stored, "Shown differently");

  // Whoever asks for something hidden learns nothing but that.
  const hidden = random.pick(EXAMPLE_FIELDS).id;
  let isAsked = false;
  const guarded = calculate({}, (fieldId, entryId) => {
    if (fieldId !== hidden) return EXAMPLE_CONTEXT.read(entryId, fieldId);
    isAsked = true;
    return UNAVAILABLE;
  });
  same(guarded.status === "unavailable", isAsked, "Hidden");

  const inputs = new Map<string, FormulaInput>(
    [...uses].map((id) => [id, random.pick(INPUTS)]),
  );
  const readOdd = (fieldId: string) => inputs.get(fieldId)!;
  same(calculate({}, readOdd), calculate({}, readOdd), "Odd values");
  return result;
}

function tryOut(source: string, random: RandomFormulas) {
  try {
    return examine(source, random);
  } catch (error) {
    throw new Error(`With the formula ${source}`, { cause: error });
  }
}

it("holds what it promises for random formulas", () => {
  const random = new RandomFormulas(SEED);
  for (let count = 0; count < FORMULAS; count++) {
    tryOut(count % 4 === 0 ? random.noise() : random.formula(), random);
  }
});

it("holds what it promises for every function", () => {
  const random = new RandomFormulas(SEED);
  const missing = random.functions.filter((name) => {
    if (name === "ERROR") return false;
    let values = 0;
    for (let count = 0; count < 100 && values < 6; count++) {
      const result = tryOut(random.callOf(name), random);
      if (result?.status === "value") values++;
    }
    return values < 6;
  });
  expect(missing).toEqual([]);
});
