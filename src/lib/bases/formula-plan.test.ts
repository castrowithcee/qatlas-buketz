import { describe, expect, it } from "vitest";
import { MAX_FORMULA_CHAIN } from "@/lib/formulas/limits";
import {
  errorAt,
  fitsResult,
  resettleFormulas,
  retypeField,
  schemaOf,
  settleFormulas,
  type PlannedField,
} from "./formula-plan";

const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const field = (
  number: number,
  type: PlannedField["type"],
  rest: Partial<PlannedField> = {},
): PlannedField => ({
  id: id(number),
  tableId: "orders",
  baseId: "shop",
  name: `F${number}`,
  type,
  format: type === "number" ? { kind: "plain" } : null,
  link: null,
  lookup: null,
  version: number,
  formula: null,
  ...rest,
});
const NUMBER = { kind: "number", format: { kind: "plain" } } as const;
const EURO = { kind: "currency", currency: "EUR" } as const;
/** Every number in the text stands for the field with that id. */
const text = (source: string) =>
  source.replace(/F(\d+)/g, (_, number: string) => `{#${id(+number)}}`);
const formula = (
  number: number,
  source: string,
  uses: number[],
  rest: Partial<PlannedField> = {},
  kept: Partial<PlannedField["formula"]> = {},
) =>
  field(number, "formula", {
    formula: {
      source: text(source),
      result: NUMBER,
      stored: true,
      bases: ["shop"],
      uses: uses.map(id),
      ...kept,
    },
    ...rest,
  });
const goods = { tableId: "goods", baseId: "store" };

/** An order leads to goods, of which it reads the price with tax, a formula. */
const PRICE = 1;
const TAXED = 2;
const LINK = 3;
const TOTAL = 4;
const MOST = 5;
const AMOUNT = 6;
const AGAIN = 7;
const fields = () => [
  field(PRICE, "number", goods),
  formula(TAXED, "F1 * 2", [PRICE], goods, { bases: ["store"] }),
  field(LINK, "link", {
    link: {
      kind: "entry",
      multiple: false,
      target: { baseId: "store", tableId: "goods", fieldId: null },
    },
  }),
  formula(
    TOTAL,
    "F3.F2 * F6",
    [LINK, TAXED, AMOUNT],
    {},
    { stored: false, bases: ["shop", "store"] },
  ),
  field(MOST, "lookup", {
    lookup: {
      linkFieldId: id(LINK),
      aggregation: "max",
      target: { ...goods, fieldId: id(TAXED), type: "formula" },
    },
  }),
  field(AMOUNT, "number"),
  formula(AGAIN, "F6 + 1", [AMOUNT]),
];
const changed = (number: number, source: string) => {
  const before = fields().find((one) => one.id === id(number))!;
  return {
    ...before,
    formula: { ...before.formula!, source: text(source) },
  };
};
const settle = (change: PlannedField) => settleFormulas(fields(), change);
const added = (source: string) => formula(9, source, [], { version: 0 });

describe("settleFormulas", () => {
  it("keeps the values of a formula over fields and kept formulas of its entry alone", () => {
    for (const [source, stored, bases] of [
      ["F6 * 2", true, ["shop"]],
      ["F7 * 2", true, ["shop"]],
      ["1 + 1", true, []],
      ["F6 + YEAR(TODAY())", false, ["shop"]],
      ["F3.F1 * 2", false, ["shop", "store"]],
      ["F5 * 2", false, ["shop", "store"]],
      ["F4 * 2", false, ["shop", "store"]],
    ] as const) {
      const settled = settle(added(source));
      expect(settled, source).toMatchObject({
        status: "ok",
        writes: [{ id: id(9), version: 0, stored }],
        outdates: stored,
      });
      expect(
        settled.status === "ok" && settled.writes[0]!.bases.toSorted(),
        source,
      ).toEqual(bases);
    }
  });

  it("passes a new type on to everything that depends on it, over bases too", () => {
    const settled = settle({ ...fields()[0]!, format: EURO });
    const result = { kind: "number", format: EURO };
    expect(settled).toMatchObject({
      status: "ok",
      writes: [
        { id: id(TAXED), version: TAXED, result, stored: true },
        { id: id(TOTAL), version: TOTAL, result, stored: false },
      ],
      // The numbers themselves stay as they are.
      outdates: false,
    });
  });

  it("has a chosen format read in place of the calculated one, which ends at the next one", () => {
    const all = () => [
      ...fields(),
      formula(8, "F7 * 2", [AGAIN]),
      formula(9, 'F8 & ""', [8], {}, { result: { kind: "text" } }),
      formula(10, "F9", [9], {}, { result: { kind: "text" } }),
    ];
    const again = (more: Partial<PlannedField>) => ({
      ...changed(AGAIN, "F6 + 1"),
      ...more,
    });
    // Over a formula whose own numbers stay it reaches a text, which is outdated by it.
    expect(settleFormulas(all(), again({ format: EURO }))).toMatchObject({
      status: "ok",
      writes: [{ id: id(8), result: { kind: "number", format: EURO } }],
      outdates: true,
    });
    const chosen = all();
    chosen.find((one) => one.id === id(8))!.format = { kind: "percent" };
    expect(settleFormulas(chosen, again({ format: EURO }))).toMatchObject({
      status: "ok",
      writes: [{ id: id(8) }],
      outdates: false,
    });
  });

  it("has kept values go when a formula is no longer kept", () => {
    expect(settle(changed(AGAIN, "YEAR(TODAY())"))).toMatchObject({
      status: "ok",
      writes: [{ id: id(AGAIN), stored: false }],
      outdates: true,
    });
    const all = fields();
    all.find((one) => one.id === id(AGAIN))!.formula!.stored = false;
    expect(settleFormulas(all, changed(AGAIN, "YEAR(TODAY())"))).toMatchObject({
      outdates: false,
    });
  });

  it("outdates what reads or keeps a number that becomes a percentage", () => {
    const percent = { kind: "percent" } as const;
    const amount = fields().find((one) => one.id === id(AMOUNT))!;
    expect(settle({ ...amount, format: percent })).toMatchObject({
      outdates: true,
    });
    expect(settle({ ...amount, format: EURO })).toMatchObject({
      outdates: false,
    });
    const again = changed(AGAIN, "F6 + 1");
    expect(settle({ ...again, format: percent })).toMatchObject({
      outdates: true,
    });
    expect(settle({ ...again, format: EURO })).toMatchObject({
      outdates: false,
    });
  });

  it("takes a format for numbers alone", () => {
    const set = (source: string) =>
      settle({ ...added(source), format: EURO }).status;
    expect(set("F6")).toBe("ok");
    expect(set("LIST(F6, 1)")).toBe("ok");
    expect(set('F6 & ""')).toBe("unfit_format");
    // One further on that has a format keeps the change away.
    const all = [...fields(), formula(8, "F7", [AGAIN], { format: EURO })];
    expect(settleFormulas(all, changed(AGAIN, 'F6 & ""'))).toEqual({
      status: "in_use",
      fieldIds: [id(8)],
    });
  });

  it("does not hold up a change for a formula that reads something gone", () => {
    const place = [
      field(LINK, "link", {
        link: { kind: "entry", multiple: true, target: null },
      }),
      field(AMOUNT, "number"),
      formula(TOTAL, `F${LINK}.F${PRICE} * F${AMOUNT}`, [LINK, AMOUNT], {
        format: EURO,
      }),
    ];
    const settled = settleFormulas(
      place,
      field(AMOUNT, "number", { format: { kind: "percent" } }),
    );
    expect(settled).toMatchObject({
      status: "ok",
      writes: [{ id: id(TOTAL), result: null, stored: false }],
    });
  });

  it("writes only what differs", () => {
    expect(settle(changed(TAXED, "F1 * 2"))).toEqual({
      status: "ok",
      writes: [],
      outdates: false,
    });
    expect(settle(changed(TAXED, "F1 * 3"))).toMatchObject({
      writes: [{ id: id(TAXED), source: text("F1 * 3"), uses: [id(PRICE)] }],
      outdates: true,
    });
  });

  it("refuses what those that read it cannot take", () => {
    for (const source of ["YEAR(TODAY())", 'F1 & ""']) {
      expect(settle(changed(TAXED, source)), source).toEqual({
        status: "in_use",
        fieldIds: expect.arrayContaining([id(TOTAL), id(MOST)]),
      });
    }
    const link = fields()[2]!;
    expect(
      settle({ ...link, link: { ...link.link!, multiple: true } }),
    ).toEqual({ status: "in_use", fieldIds: [id(TOTAL)] });
    // Within the table a formula may read one that is not kept, over a link it may not.
    expect(settle(changed(AGAIN, "F4 + 1"))).toMatchObject({ status: "ok" });
  });

  it("does not fit what it reads, or something that is not kept over a link", () => {
    expect(settle(added("F3 * 2"))).toEqual({ status: "unfit" });
    const all = fields();
    all[1]!.formula!.stored = false;
    expect(settleFormulas(all, added("F3.F2"))).toEqual({ status: "unfit" });
  });

  it("refuses circles, beginning with the changed field, and long chains", () => {
    expect(settle(changed(AGAIN, "F7"))).toEqual({
      status: "cycle",
      fieldIds: [id(AGAIN)],
    });
    const circle = [...fields(), formula(8, "F7 + 1", [AGAIN])];
    expect(settleFormulas(circle, changed(AGAIN, "F8"))).toEqual({
      status: "cycle",
      fieldIds: [id(AGAIN), id(8)],
    });
    const chain = Array.from({ length: MAX_FORMULA_CHAIN }, (_, n) =>
      formula(100 + n, n ? `F${99 + n} + 1` : "F6", [n ? 99 + n : AMOUNT]),
    );
    const last = 99 + MAX_FORMULA_CHAIN;
    const next = formula(last + 1, `F${last} + 1`, []);
    expect(settleFormulas([...fields(), ...chain], next)).toMatchObject({
      status: "too_deep",
    });
    expect(
      settleFormulas([...fields(), ...chain.slice(0, -1)], {
        ...next,
        formula: { ...next.formula!, source: text(`F${last - 1} + 1`) },
      }),
    ).toMatchObject({ status: "ok" });
  });
});

it("tells what a lookup can make of a result", () => {
  const list = { kind: "list", of: NUMBER } as const;
  const date = { kind: "date", time: true } as const;
  const takes = (result: Parameters<typeof fitsResult>[1]) =>
    (["sum", "average", "min", "max", "list"] as const).filter((how) =>
      fitsResult(how, result),
    );
  expect(takes(NUMBER)).toEqual(["sum", "average", "min", "max", "list"]);
  expect(takes(date)).toEqual(["min", "max", "list"]);
  for (const other of [{ kind: "text" }, { kind: "boolean" }, list] as const) {
    expect(takes(other), other.kind).toEqual(["list"]);
  }
  expect(takes(null)).toEqual([]);
});

it("puts an error where the text names the field", () => {
  const place = { schema: schemaOf(fields()), tableId: "orders" };
  const at = (fieldId: string | null) =>
    errorAt("1 + {F3.F2} + F6", place, fieldId, "circular_field", "x");
  expect(at(id(TAXED))).toMatchObject({ start: 4, end: 11 });
  expect(at(id(AMOUNT))).toMatchObject({ start: 14, end: 16 });
  expect(at(null)).toMatchObject({ start: 0, end: 16 });
});

describe("resettleFormulas", () => {
  const resettle = (
    replaced: PlannedField[],
    back: number[] = [TAXED, TOTAL, MOST, AGAIN],
  ) => {
    const byId = new Map(replaced.map((one) => [one.id, one]));
    const all = fields().map((one) => byId.get(one.id) ?? one);
    const added = replaced.filter(({ id }) => !all.some((o) => o.id === id));
    return resettleFormulas([...all, ...added], new Set(back.map(id)));
  };

  it("writes nothing where all is as before", () => {
    expect(resettle([])).toEqual({ writes: [], unfit: [] });
  });

  it("writes what formulas result in now, also over others", () => {
    const { writes, unfit } = resettle([
      field(PRICE, "number", { ...goods, format: EURO }),
    ]);
    expect(unfit).toEqual([]);
    expect(writes).toMatchObject([
      { id: id(TAXED), result: { kind: "number", format: EURO } },
      { id: id(TOTAL), result: { kind: "number", format: EURO } },
    ]);
  });

  it("finds a formula and a lookup that do not fit any more, but not what reads them", () => {
    // F6 is a date by now, and F9 reads F7.
    expect(
      resettle(
        [
          field(AMOUNT, "date"),
          formula(AGAIN, "F6 * 2", [AMOUNT]),
          formula(9, "F7 + 1", [AGAIN]),
        ],
        [TOTAL, AGAIN, 9],
      ),
    ).toEqual({ writes: [], unfit: [id(TOTAL), id(AGAIN)] });
    // Nothing is the greatest of texts.
    expect(
      resettle(
        [
          formula(TAXED, '"x"', [], goods, {
            bases: [],
            result: { kind: "text" },
          }),
        ],
        [MOST],
      ),
    ).toEqual({ writes: [], unfit: [id(MOST)] });
  });

  it("breaks a circle that arose without the restored ones, and only there", () => {
    // F6 became a formula over F9 while F7, which F9 reads, was away.
    const circle = [
      formula(AMOUNT, "F9 * 2", [9]),
      formula(9, "F7 + 1", [AGAIN]),
    ];
    const { unfit } = resettle(circle, [AGAIN]);
    expect(unfit).toEqual([id(AGAIN)]);
    expect(() => resettle(circle, [MOST])).toThrow("The formulas of a table");
  });
});

describe("retypeField", () => {
  it("tells what no longer works, with all that depends on it", () => {
    const all = retypeField(fields(), id(PRICE), {
      type: "checkbox",
      format: null,
    });
    expect(all.unfit).toEqual([id(TAXED)]);
    expect(all.unavailable.toSorted()).toEqual([TAXED, TOTAL, MOST].map(id));
    expect(all.writes).toEqual([]);
  });

  it("keeps the formulas that read the new type, and nothing of others", () => {
    const text = formula(9, "LEN(F6)", [AMOUNT]);
    const alone = [field(AMOUNT, "number"), text, field(PRICE, "date", goods)];
    expect(
      retypeField(alone, id(AMOUNT), { type: "text", format: null }),
    ).toMatchObject({ unfit: [], unavailable: [] });
    expect(
      retypeField(fields(), id(LINK + 100), { type: "text", format: null }),
    ).toEqual({ writes: [], unfit: [], unavailable: [] });
  });
});
