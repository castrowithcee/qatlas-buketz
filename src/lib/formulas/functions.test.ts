import { describe, expect, it } from "vitest";
import { EXAMPLE_CONTEXT, EXAMPLE_FIELDS, EXAMPLE_TABLE } from "./example";
import { DEFINITIONS } from "./functions";
import {
  calculateFormula,
  checkFormula,
  FORMULA_FUNCTIONS,
  formatFormulaValue,
  FormulaSchema,
  UNAVAILABLE,
  type Formula,
  type FormulaOutput,
  type FormulaType,
} from "./index";
import { tokenize } from "./lexer";
import { parse } from "./parser";

const place = {
  tableId: EXAMPLE_TABLE.tableId,
  schema: new FormulaSchema([
    ...EXAMPLE_FIELDS,
    {
      ...EXAMPLE_FIELDS[0]!,
      id: "00000000-0000-4000-8000-0000000000ff",
      name: "Geheim",
      type: "checkbox",
    },
  ]),
};
const SECRET = place.schema.find(place.tableId, "Geheim");

function check(source: string): Formula {
  const checked = checkFormula(source, place);
  if (!checked.ok) {
    throw new Error(`${source}: ${JSON.stringify(checked.errors)}`);
  }
  return checked.formula;
}

describe.each(FORMULA_FUNCTIONS)("$name", ({ name, ...told }) => {
  it("is described", () => {
    expect(told.syntax.startsWith(`${name}(`)).toBe(true);
    expect(told.description).toMatch(/^[A-ZÄÖÜ0-9].*\.$/);
    expect(told.description).not.toMatch(/[;–—]/);
    expect(told.keywords.length).toBeGreaterThan(0);
    expect(told.examples.length).toBeGreaterThan(0);
  });

  it.each(told.examples)("calculates $formula", ({ formula, result }) => {
    expect(formula.toUpperCase()).toContain(`${name}(`);
    const checked = check(formula);
    const calculated = calculateFormula(checked, EXAMPLE_CONTEXT);
    if (calculated.status !== "value") throw new Error(calculated.status);
    expect([calculated.value, fits(calculated.value, checked.type!)]).toEqual([
      calculated.value,
      true,
    ]);
    if (!checked.usesNow) {
      const now = new Date("2001-02-03T04:05:06Z");
      expect(calculateFormula(checked, { ...EXAMPLE_CONTEXT, now })).toEqual(
        calculated,
      );
    }
    if (!checked.usesTimeZone) {
      const timeZone = "Pacific/Kiritimati";
      expect(
        calculateFormula(checked, { ...EXAMPLE_CONTEXT, timeZone }),
      ).toEqual(calculated);
    }
    expect(
      formatFormulaValue(
        calculated.value,
        checked.type,
        EXAMPLE_CONTEXT.timeZone,
      ),
    ).toBe(result);
  });

  it("cannot hide that an argument is unavailable", () => {
    let asked = 0;
    let places = 0;
    for (const { formula } of told.examples) {
      for (const { start, end } of argumentsOf(formula)) {
        const argument = formula.slice(start, end);
        // Has the type of the argument, and needs the secret as soon as it is calculated.
        const source = `${formula.slice(0, start)}IF({Geheim}, ${argument}, ${argument})${formula.slice(end)}`;
        const checked = checkFormula(source, place);
        if (!checked.ok) throw new Error(source);
        places++;
        let isAsked = false;
        const { status } = calculateFormula(checked.formula, {
          ...EXAMPLE_CONTEXT,
          read(entryId, fieldId) {
            if (typeof SECRET === "string" || fieldId !== SECRET.id) {
              return EXAMPLE_CONTEXT.read(entryId, fieldId);
            }
            isAsked = true;
            return UNAVAILABLE;
          },
        });
        expect([source, status]).toEqual([
          source,
          isAsked ? "unavailable" : "value",
        ]);
        if (isAsked) asked++;
      }
    }
    expect(asked > 0).toBe(places > 0);
  });
});

function fits(value: FormulaOutput, type: FormulaType): boolean {
  if (value === null) return true;
  if (type.kind === "list") {
    return (
      Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => fits(item, type.of))
    );
  }
  if (type.kind !== "date") {
    const kind = type.kind === "text" ? "string" : type.kind;
    return typeof value === kind;
  }
  return (
    typeof value === "string" &&
    (type.time ? /^\d{4}-\d\d-\d\dT.*Z$/ : /^\d{4}-\d\d-\d\d$/).test(value)
  );
}

/** Every argument in it that is a value, however deep. */
function argumentsOf(formula: string) {
  const found: { start: number; end: number }[] = [];
  const pending = [parse(tokenize(formula)).node!];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if (node.kind === "call") {
      found.push(...node.args);
      pending.push(...node.args);
    } else if (node.kind === "let") {
      const values = [...node.pairs.map(({ value }) => value), node.body];
      found.push(...values);
      pending.push(...values);
    } else if (node.kind === "chain") {
      pending.push(node.first, ...node.rest.map(({ operand }) => operand));
    }
  }
  return found;
}

it("names every function once", () => {
  const names = DEFINITIONS.map(({ name }) => name);
  expect(new Set(names).size).toBe(names.length);
  expect(names.every((name) => /^[A-Z][A-Z0-9_]*$/.test(name))).toBe(true);
});
