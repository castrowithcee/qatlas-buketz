import { describe, expect, it } from "vitest";
import type { FormulaType } from "@/lib/formulas";
import type { PlannedField } from "./formula-plan";
import { calculateEntries, type FormulaSources } from "./formula-values";

const id = (name: string) =>
  `00000000-0000-4000-8000-${Buffer.from(name).toString("hex").padStart(12, "0")}`;
const PLAIN = { kind: "number", format: { kind: "plain" } } as const;
const PERCENT = { kind: "number", format: { kind: "percent" } } as const;
const TEXT = { kind: "text" } as const;

const field = (
  name: string,
  type: PlannedField["type"],
  rest: Partial<PlannedField> = {},
): PlannedField => ({
  id: id(name),
  tableId: "t",
  baseId: "b",
  name,
  type,
  format: null,
  link: null,
  lookup: null,
  version: 1,
  formula: null,
  ...rest,
});
/** Every letter in braces stands for the field with that name. */
const formula = (
  name: string,
  source: string,
  result: FormulaType,
  format: PlannedField["format"] = null,
) =>
  field(name, "formula", {
    format,
    formula: {
      source: source.replace(/\{(\w)\}/g, (_, one: string) => `{#${id(one)}}`),
      result,
      stored: true,
      bases: ["b"],
      uses: [...source.matchAll(/\{(\w)\}/g)].map(([, one]) => id(one!)),
    },
  });
const entry = (values: Record<string, unknown> = {}, name = "e") => ({
  id: name,
  values: Object.fromEntries(
    Object.entries(values).map(([key, value]) => [id(key), value]),
  ) as FormulaSources["entries"][number]["values"],
  createdAt: "2026-07-01T10:00:00.123456+02:00",
  updatedAt: "2026-07-02T10:00:00+00:00",
  createdBy: "anna",
  updatedBy: "gone",
});
const sources = (
  fields: PlannedField[],
  entries: FormulaSources["entries"],
): FormulaSources => ({
  tableId: "t",
  revision: 1,
  timeZone: "Europe/Berlin",
  fields,
  options: { red: "Rot", blue: "Blau" },
  accounts: { anna: "Anna" },
  entries,
});
/** Values and codes of errors by the names of the fields. */
async function calculate(
  fields: PlannedField[],
  values: Record<string, unknown> = {},
) {
  const [result] = await calculateEntries(
    sources(fields, [entry(values)]),
    Infinity,
  );
  const names = new Map(fields.map((one) => [one.id, one.name]));
  return Object.fromEntries([
    ...Object.entries(result!.values).map(([key, value]) => [
      names.get(key),
      value,
    ]),
    ...Object.entries(result!.errors ?? {}).map(([key, { code }]) => [
      names.get(key),
      { code },
    ]),
  ]);
}

describe("calculateEntries", () => {
  it("reads every type as formulas mean it", async () => {
    const fields = [
      field("a", "number"),
      field("b", "single_select"),
      field("c", "multi_select"),
      field("d", "person"),
      field("e", "created_at"),
      field("f", "updated_by"),
      field("g", "checkbox"),
      field("h", "date"),
      formula("s", '{b} & "/" & {d} & "/" & {f}', TEXT),
      formula("l", "{c}", { kind: "list", of: TEXT }),
      formula("m", "{e}", { kind: "date", time: true }),
      formula("n", "IF({g}, {a}, 0)", PLAIN),
      formula("o", "{h} + 1", { kind: "date", time: false }),
    ];
    expect(
      await calculate(fields, {
        a: 0.1,
        b: "red",
        c: ["blue", "red", "gone"],
        d: "anna",
        g: true,
        h: "2026-12-31",
      }),
    ).toEqual({
      s: "Rot/Anna/",
      l: ["Blau", "Rot"],
      m: "2026-07-01T08:00:00.123Z",
      n: 0.1,
      o: "2027-01-01",
    });
    // What is empty is missing.
    expect(await calculate(fields)).toEqual({
      s: "//",
      m: "2026-07-01T08:00:00.123Z",
      n: 0,
    });
  });

  it("takes a percentage as its share and keeps it as it is shown", async () => {
    const percent = { format: { kind: "percent" } } as const;
    const fields = [
      field("a", "number", percent),
      formula("b", "{a}", PERCENT),
      formula("c", "{b} * 200", PLAIN),
      formula("d", "0.07", PLAIN, { kind: "percent" }),
      formula("e", "{d} * 1", PERCENT),
      formula("f", "LIST({a}, 0.5)", { kind: "list", of: PERCENT }),
    ];
    expect(await calculate(fields, { a: 5.5 })).toEqual({
      b: 5.5,
      c: 11,
      d: 7,
      e: 7,
      f: [5.5, 50],
    });
    const large = [
      formula("a", "POWER(10, 307) * 9", PLAIN, { kind: "percent" }),
    ];
    expect(await calculate(large)).toEqual({ a: { code: "number_range" } });
  });

  it("follows the order in which formulas read each other, and errors stay with them", async () => {
    const fields = [
      formula("c", "{b} + 1", PLAIN),
      formula("b", "1 / {a}", PLAIN),
      formula("d", "IFERROR({b}, 7)", PLAIN),
      formula("e", "2", PLAIN),
      field("a", "number"),
    ];
    expect(await calculate(fields, { a: 4 })).toEqual({
      b: 0.25,
      c: 1.25,
      d: 0.25,
      e: 2,
    });
    expect(await calculate(fields, { a: 0 })).toEqual({
      b: { code: "division_by_zero" },
      c: { code: "field_error" },
      d: 7,
      e: 2,
    });
  });

  it("does not stop at a formula that no longer works", async () => {
    const fields = [formula("a", "GONE(1)", PLAIN), formula("b", "1", PLAIN)];
    expect(await calculate(fields)).toEqual({
      a: { code: "unknown_function" },
      b: 1,
    });
  });

  it("keeps no text that the database does not store", async () => {
    const fields = [field("a", "text"), formula("b", "LEFT({a}, 1)", TEXT)];
    for (const text of ["\u{1f600}x", "x\0", "\ud83d"]) {
      const { b } = await calculate(fields, { a: text });
      expect(String(b).isWellFormed(), JSON.stringify(text)).toBe(true);
      expect(b).not.toContain("\0");
    }
  });

  it("waits with what reads a value that is still to be converted", async () => {
    const all = sources(
      [
        field("a", "number"),
        formula("b", "{a} + 1", PLAIN),
        formula("c", "{b} + 1", PLAIN),
        formula("d", "2", PLAIN),
      ],
      [entry({ a: "1" }, "1"), entry({ a: 1 }, "2")],
    );
    const [waits, done] = await calculateEntries(
      { ...all, pending: { "1": [id("a")] } },
      Infinity,
    );
    expect(waits).toMatchObject({ unavailable: [id("b"), id("c")] });
    expect(waits!.values).toEqual({ [id("d")]: 2 });
    expect(done).toMatchObject({
      values: { [id("b")]: 2, [id("c")]: 3, [id("d")]: 2 },
    });
    expect(done!.unavailable).toBeFalsy();
  });

  it("ends in time, but never without an entry", async () => {
    const all = sources(
      [formula("a", "1", PLAIN)],
      [entry({}, "1"), entry({}, "2")],
    );
    expect(await calculateEntries(all, 0)).toMatchObject([{ id: "1" }]);
    expect(await calculateEntries(all, Infinity)).toHaveLength(2);
  });
});
