import { describe, expect, it } from "vitest";
import {
  BASE_CONVERSIONS,
  canConvert,
  conversionPlanner,
  CONVERSIONS,
  convertFieldValue,
  fieldValueText,
  planConversion,
} from "./conversion-rules";
import {
  BASE_FIELD_TYPES,
  FIELD_TYPES,
  TEXT_VALUE_MAX_LENGTH,
  type BaseFieldType,
  type FieldType,
} from "./value";

const id = (n: number) => `${n}b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10`;
const names = new Map([
  [id(1), "8"],
  [id(2), "Rot, dunkel"],
  [id(3), "2027-03-01"],
  [id(4), "ja"],
  [id(5), "Ada"],
]);
type Filled = Parameters<typeof convertFieldValue>[2];
const option = (name: string) => ({ option: name });
const value = (raw: unknown) => ({ value: raw });

// Every admissible pair: a value with what becomes of it, null for not convertible.
const cases: Partial<Record<`${FieldType} ${FieldType}`, [Filled, unknown][]>> =
  {
    "text number": [
      ["0", value(0)],
      ["-0", value(-0)],
      [" 42 ", value(42)],
      ["-1.5", value(-1.5)],
      ["1,5", value(1.5)],
      ["0.125", value(0.125)],
      ["1234.567", value(1234.567)],
      ["1.2345", value(1.2345)],
      ["123456789012345", value(123456789012345)],
      ["1.234", null],
      ["12,000", null],
      ["1.234,5", null],
      ["01234", null],
      ["1234567890123456", null],
      ["1e3", null],
      ["+49", null],
      ["5 €", null],
      ["1.", null],
      ["NaN", null],
    ],
    "text date": [
      [" 2027-03-01 ", value("2027-03-01")],
      ["1.3.2027", value("2027-03-01")],
      ["31.12.2027", value("2027-12-31")],
      ["01/03/2027", null],
      ["1.3.27", null],
      ["morgen", null],
    ],
    "text checkbox": [
      ["Ja", value(true)],
      [" yes ", value(true)],
      ["TRUE", value(true)],
      ["nein", value(false)],
      ["No", value(false)],
      ["false", value(false)],
      ["0", null],
      ["1", null],
      ["x", null],
    ],
    "text single_select": [
      [" In   Arbeit ", option("In Arbeit")],
      ["0", option("0")],
      ["x".repeat(100), option("x".repeat(100))],
      ["x".repeat(101), null],
    ],
    "text multi_select": [
      ["a, b", option("a, b")],
      ["x".repeat(101), null],
    ],
    "number text": [
      [0, value("0")],
      [-1.5, value("-1.5")],
    ],
    "number single_select": [[0, option("0")]],
    "number multi_select": [[2.5, option("2.5")]],
    "date text": [["2027-03-01", value("2027-03-01")]],
    "date single_select": [["2027-03-01", option("2027-03-01")]],
    "date multi_select": [["2027-03-01", option("2027-03-01")]],
    "checkbox text": [
      [true, value("Ja")],
      [false, value("Nein")],
    ],
    "checkbox single_select": [[false, option("Nein")]],
    "checkbox multi_select": [[true, option("Ja")]],
    "single_select text": [[id(2), value("Rot, dunkel")]],
    "single_select number": [
      [id(1), value(8)],
      [id(2), null],
    ],
    "single_select date": [
      [id(3), value("2027-03-01")],
      [id(1), null],
    ],
    "single_select checkbox": [
      [id(4), value(true)],
      [id(1), null],
    ],
    "single_select multi_select": [[id(2), value([id(2)])]],
    "multi_select text": [
      [[id(1)], value("8")],
      [[id(4), id(5)], value("ja, Ada")],
    ],
    "multi_select number": [
      [[id(1)], value(8)],
      [[id(1), id(4)], null],
      [[id(2)], null],
    ],
    "multi_select date": [
      [[id(3)], value("2027-03-01")],
      [[id(3), id(1)], null],
    ],
    "multi_select checkbox": [
      [[id(4)], value(true)],
      [[id(4), id(1)], null],
    ],
    "multi_select single_select": [
      [[id(2)], value(id(2))],
      [[id(2), id(1)], null],
    ],
  };

describe("convertFieldValue", () => {
  it("has a case for every admissible pair and refuses the others", () => {
    const admissible = FIELD_TYPES.flatMap((from) =>
      CONVERSIONS[from].map((to) => `${from} ${to}`),
    );
    expect(Object.keys(cases).sort()).toEqual(admissible.sort());
    expect(admissible).toHaveLength(24);
    for (const from of FIELD_TYPES) {
      expect(canConvert(from, from), from).toBe(false);
      for (const to of FIELD_TYPES) {
        if (canConvert(from, to)) continue;
        expect(() => convertFieldValue(from, to, "x", names)).toThrow();
      }
    }
  });

  for (const [pair, list] of Object.entries(cases)) {
    const [from, to] = pair.split(" ") as [FieldType, FieldType];
    it.each(list)(`${from} to ${to}: %j`, (raw, expected) => {
      expect(convertFieldValue(from, to, raw, names)).toEqual(expected);
    });
  }
});

describe("the types that only bases have", () => {
  it("are none of tasks, and nothing leads to or from values that are kept elsewhere", () => {
    for (const from of BASE_FIELD_TYPES) {
      for (const to of BASE_CONVERSIONS[from]) {
        expect(BASE_CONVERSIONS[to], `${from} to ${to}`).not.toHaveLength(0);
        expect(to).not.toBe(from);
      }
    }
    expect(
      BASE_FIELD_TYPES.filter((type) => BASE_CONVERSIONS[type].length === 0),
    ).toEqual(
      expect.arrayContaining([
        ...["person", "link", "lookup", "formula", "file"],
        ...["created_at", "updated_at", "created_by", "updated_by"],
      ]),
    );
  });

  const convert = (from: BaseFieldType, to: BaseFieldType, raw: Filled) =>
    planConversion(
      from,
      to,
      [raw],
      [...names].map(([id, name]) => ({ id, name, active: true })),
      () => "new",
    ).results[0]?.value ?? null;
  it.each([
    ["text", "email", "ada@example.org", "ada@example.org"],
    ["text", "email", "Ada", null],
    ["text", "url", "https://example.org/a", "https://example.org/a"],
    ["text", "url", "example", null],
    ["text", "long_text", "Ada", "Ada"],
    ["long_text", "number", "1,5", 1.5],
    ["long_text", "single_select", "8", id(1)],
    ["url", "text", "https://example.org/a", "https://example.org/a"],
    ["email", "multi_select", "ada@example.org", ["new"]],
    ["number", "long_text", 1.5, "1.5"],
    ["checkbox", "long_text", true, "Ja"],
    ["multi_select", "long_text", [id(4), id(5)], "ja, Ada"],
    ["single_select", "email", id(5), null],
  ] as const)("%s to %s: %j", (from, to, raw, expected) => {
    expect(convert(from, to, raw as Filled)).toEqual(expected);
  });
});

describe("conversionPlanner", () => {
  it("takes the options of earlier parts again", () => {
    let next = 0;
    const planner = conversionPlanner(
      "text",
      "single_select",
      [],
      () => `new-${++next}`,
    );
    expect(planner.convert("Rot")).toEqual({ value: "new-1", option: "Rot" });
    expect(planner.options().newOptions).toHaveLength(1);
    expect(planner.convert("Blau")).toEqual({ value: "new-2", option: "Blau" });
    expect(planner.convert("Rot")).toEqual({ value: "new-1", option: "Rot" });
    expect(planner.options()).toEqual({
      newOptions: [
        { id: "new-2", name: "Blau" },
        { id: "new-1", name: "Rot" },
      ],
      reactivatedOptions: [],
    });
  });
});

describe("planConversion", () => {
  const plan = (
    from: FieldType,
    to: FieldType,
    values: Filled[],
    existing: Parameters<typeof planConversion>[3] = [],
  ) => {
    let next = 0;
    return planConversion(from, to, values, existing, () => `new-${++next}`);
  };

  it("creates one option per name, in the order of the names", () => {
    expect(plan("text", "single_select", ["10", "9", " 10 ", "9"])).toEqual({
      results: [
        { value: "new-1", option: "10" },
        { value: "new-2", option: "9" },
        { value: "new-1", option: "10" },
        { value: "new-2", option: "9" },
      ],
      newOptions: [
        { id: "new-2", name: "9" },
        { id: "new-1", name: "10" },
      ],
      reactivatedOptions: [],
    });
    expect(plan("checkbox", "multi_select", [false]).results).toEqual([
      { value: ["new-1"], option: "Nein" },
    ]);
  });

  it("takes the first option of the name instead of a new one", () => {
    const existing = [
      { id: id(1), name: "Rot", active: true },
      { id: id(2), name: "Rot", active: false },
      { id: id(3), name: "Blau", active: false },
      { id: id(4), name: "Blau", active: false },
      { id: id(5), name: "Grau", active: false },
    ];
    expect(
      plan("text", "single_select", ["Rot", "Blau", " Blau", "rot"], existing),
    ).toEqual({
      results: [
        { value: id(1), option: "Rot" },
        { value: id(3), option: "Blau" },
        { value: id(3), option: "Blau" },
        { value: "new-1", option: "rot" },
      ],
      newOptions: [{ id: "new-1", name: "rot" }],
      reactivatedOptions: [{ id: id(3), name: "Blau" }],
    });
  });

  it("passes every result through the type check", () => {
    const long = "x".repeat(TEXT_VALUE_MAX_LENGTH / 2);
    expect(
      plan(
        "multi_select",
        "text",
        [[id(1), id(2)]],
        [1, 2].map((n) => ({ id: id(n), name: long, active: true })),
      ).results,
    ).toEqual([null]);
    expect(plan("text", "date", ["31.02.2027", "2027-02-29"]).results).toEqual([
      null,
      null,
    ]);
    expect(Object.is(plan("text", "number", ["-0"]).results[0]!.value, 0)).toBe(
      true,
    );
  });
});

describe("fieldValueText", () => {
  it("keeps 0 and false apart from nothing", () => {
    expect(fieldValueText("number", 0, names)).toBe("0");
    expect(fieldValueText("checkbox", false, names)).toBe("Nein");
  });
});
