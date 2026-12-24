import { describe, expect, it } from "vitest";
import { EXAMPLE_CONTEXT, EXAMPLE_FIELDS, EXAMPLE_TABLE } from "./example";
import {
  calculateFormula,
  checkFormula,
  FormulaSchema,
  loadFormula,
  orderCalculations,
  type FormulaInput,
} from "./index";

/** Far more than any of these takes, and far less than each of them took without its limit. */
const LONGEST_MS = 10_000;

function inTime<T>(work: () => T): T {
  const start = performance.now();
  const result = work();
  expect(performance.now() - start).toBeLessThan(LONGEST_MS);
  return result;
}

const ENTRIES = Array.from({ length: 10_000 }, (_, index) => ({
  id: "order-1",
  name: `B-${index}`,
}));

/** With 10,000 linked orders and a long note. */
function calculate(source: string, note: FormulaInput = "a".repeat(100_000)) {
  const checked = checkFormula(source, EXAMPLE_TABLE);
  if (!checked.ok) throw new Error(checked.errors[0]!.message);
  const inputs = new Map<string, FormulaInput>([
    ["Bestellungen", ENTRIES],
    ["Notiz", note],
  ]);
  const byId = new Map<string, FormulaInput | undefined>(
    EXAMPLE_FIELDS.map(({ id, name }) => [id, inputs.get(name)]),
  );
  const result = inTime(() =>
    calculateFormula(checked.formula, {
      ...EXAMPLE_CONTEXT,
      read: (entryId, fieldId) =>
        byId.get(fieldId) ?? EXAMPLE_CONTEXT.read(entryId, fieldId),
    }),
  );
  if (result.status === "error") return result.error.code;
  return result.status === "value" ? result.value : result.status;
}

describe("the time of a calculation", () => {
  it.each([
    ["COUNT(MAP({Bestellungen}, LOG(index + 1, 7)))"],
    ["COUNT(MAP({Bestellungen}, POWER(index, 0.5)))"],
    ["COUNT(MAP({Bestellungen}, WORKDAY(TODAY(), 1, {Bestellungen.Datum})))"],
    ["COUNT(UNIQUE(MAP({Bestellungen}, {Notiz})))"],
    ["MAP({Bestellungen}, {Notiz})"],
    ["COUNT(MAP({Bestellungen}, SEARCH(index, {Notiz})))"],
    ['REGEX_REPLACE({Notiz}, "a*b|a", "")'],
    ['REGEX_REPLACE({Notiz}, "[^x]*x|.", "")'],
    [
      'COUNT(MAP({Bestellungen}, REGEX_MATCH("a", "(\\p{L}\\pN){20}" & index)))',
    ],
    [
      'COUNT(MAP({Bestellungen}, DATETIME_FORMAT(NOW(), "HH", "Etc/GMT+" & index)))',
    ],
  ])("ends %s", (source) => {
    expect(calculate(source)).toMatch(/^(limit|invalid_time_zone)$/);
  });

  it("ends many groups that are remembered again and again", () => {
    const groups = "(a)|".repeat(200);
    const source = `REGEX_REPLACE({Notiz}, "(${groups}b)*", "$1")`;
    expect(calculate(source)).toBe("limit");
  });

  it("stays short for marks that have to be put in order", () => {
    const marks = "\u0315\u0300".repeat(50_000);
    expect(calculate('{Notiz} = "a"', marks)).toBe(false);
    expect(calculate('{Notiz} < "a"', marks)).toBe(true);
    // Which stay the same where a script needs them.
    expect(calculate('{Notiz} = "Ä"', "a\u0308")).toBe(true);
  });

  it.each([
    ['LEN(REGEX_REPLACE({Notiz}, "\\s+", " "))', 40_000],
    ['LEN(REGEX_REPLACE({Notiz}, " ", ""))', 30_000],
    ['LEN(REGEX_REPLACE({Notiz}, "(\\d+)", "<$1>"))', 70_000],
    ['LEN(REGEX_REPLACE({Notiz}, "a.b|\\d", ""))', 40_000],
    ['LEN(REGEX_REPLACE({Notiz}, "[^a-z ]", ""))', 40_000],
    ["LEN(FORMAT_NUMBER(POWER(10, 300), 2))", 404],
    ["COUNT(MAP({Bestellungen}, ROUND(index / 3, 2)))", 10_000],
    ["ROUND(SUM(MAP(LIST(1, 2, 3), LN(current))), 4)", 1.7918],
  ])("leaves enough for %s", (source, expected) => {
    expect(calculate(source, "ab  1".repeat(10_000))).toBe(expected);
  });
});

describe("the time of a check", () => {
  const link = {
    kind: "entry",
    multiple: true,
    target: { baseId: "base", tableId: "table", fieldId: null },
  } as const;
  const field = (number: number, name: string) => ({
    ...EXAMPLE_FIELDS[0]!,
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`,
    tableId: "table",
    name,
  });
  const long = "Ein ziemlich langer Name eines Felds mit vielen Zeichen ";
  const place = {
    tableId: "table",
    schema: new FormulaSchema([
      { ...field(1, "a"), type: "link", link },
      ...Array.from({ length: 500 }, (_, index) =>
        field(index + 2, `${long} ${index}`),
      ),
    ]),
  };

  it.each([
    ["values", `COUNT(LIST(${"1,".repeat(4_900)}1))`],
    ["alternatives", `COALESCE(${"1,".repeat(4_900)}1)`],
    [
      "variables",
      `LET(${Array.from({ length: 600 }, (_, index) => `v${index},1,`).join("")}v0${"+V0".repeat(900)})`,
    ],
  ])("is short for many %s", (_, source) => {
    expect(inTime(() => checkFormula(source, place)).ok).toBe(true);
  });

  it.each([
    ["fields that do not exist", `{${long} x}+`.repeat(150) + "1", 20],
    ["names that do not exist", "zz+".repeat(3_300) + "1", 20],
    ["steps in one name", `{${"a.".repeat(4_900)}a}`, 1],
    ["steps", `${"a.".repeat(4_900)}a`, 1],
  ])("is short for many %s", (_, source, count) => {
    const checked = inTime(() => checkFormula(source, place));
    expect(checked.ok ? 0 : checked.errors.length).toBe(count);
  });

  it("refuses a stored formula that nobody could have written", () => {
    const checked = loadFormula(`1${"+1".repeat(30_000)}`, place);
    expect(checked.ok || checked.errors[0]!.code).toBe("too_long");
    const { id } = field(1, "a");
    const stored = `COUNT({#${id}})${`+COUNT({#${id}})`.repeat(1_000)}`;
    expect(loadFormula(stored, place).ok).toBe(true);
  });
});

it("orders many fields, whatever they read", () => {
  const ring = Array.from({ length: 20_000 }, (_, index) => ({
    fieldId: `f${index}`,
    reads: [`f${(index + 1) % 20_000}`],
  }));
  const layers = Array.from({ length: 2_000 }, (_, index) => ({
    fieldId: `f${index}`,
    reads: Array.from(
      { length: 50 },
      (_, other) => `f${(Math.floor(index / 50) - 1) * 50 + other}`,
    ),
  }));
  expect(inTime(() => orderCalculations(ring))).toMatchObject({
    problem: "cycle",
  });
  expect(inTime(() => orderCalculations(layers)).ok).toBe(true);
});
