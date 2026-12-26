import { describe, expect, it } from "vitest";
import type { BaseChart, BaseChartPart } from "@/lib/bases";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { chartDrawing } from "./chart-drawing";
import { fieldOf, first } from "./test-table";

const kind = fieldOf("single_select", { name: "Art" });
const day = fieldOf("date", { name: "Datum" });
const price = fieldOf("number", {
  name: "Preis",
  format: { kind: "currency", currency: "EUR" },
});
const fields = [first, kind, day, price];
const part = (
  value: BaseChartPart["value"],
  amount: number | null,
  more: Partial<BaseChart["groups"][0]> = {},
) => ({ value, count: 1, amount, ...more });
const sum = { summary: "sum", fieldId: "number" } as const;

function draw(
  groups: BaseChart["groups"],
  options: { chart?: object; group?: object | null; filter?: object } = {},
  more: Partial<BaseChart> = {},
) {
  const all = {
    ...baseViewOptionsSchema.parse({}),
    chart: { kind: "column", value: sum },
    group: { fieldId: "single_select" },
    ...options,
  } as Parameters<typeof chartDrawing>[1];
  const chart = { count: 9, amount: 9, groups, secondGroups: [], hidden: {} };
  return chartDrawing({ ...chart, ...more }, all, fields, [], "Weine");
}
const shown = ({ parts }: ReturnType<typeof draw>) =>
  parts.map(({ label, amount }) => [label, amount]);

describe("the parts of a chart", () => {
  const some = [
    part("a", 2),
    part("b", 5),
    part("old", null),
    part(null, 100),
    part(null, 50, { combined: 12, count: 20 }),
  ];

  it("go by their amount, behind them what has no value and then the rest", () => {
    const drawing = draw(some);
    expect(shown(drawing)).toEqual([
      ["B", 5],
      ["A", 2],
      ["Alt", null],
      ["Ohne Angabe", 100],
      ["Weitere (12)", 50],
    ]);
    expect(drawing.title).toBe("Preis je Art");
    expect(drawing.parts.map(({ color }) => color)).toEqual([
      "blue",
      "blue",
      "blue",
      "neutral",
      "neutral",
    ]);
  });

  it("leave a rest far larger than all others out of columns and bars, but not out of a ring", () => {
    const asides = (rest: number, kind: string) =>
      draw([part("a", -2), part("b", 5), part(null, rest, { combined: 3 })], {
        chart: { kind, value: sum },
      }).parts.flatMap(({ label, isAside }) => (isAside ? [label] : []));
    for (const kind of ["column", "bar"]) {
      expect(asides(11, kind)).toEqual(["Weitere (3)"]);
      expect(asides(-11, kind)).toEqual(["Weitere (3)"]);
      expect(asides(10, kind)).toEqual([]);
    }
    expect(asides(11, "ring")).toEqual([]);
  });

  it("of a ring have the color of their value, whatever its rank", () => {
    const colors = (groups: BaseChart["groups"]) =>
      Object.fromEntries(
        draw(groups, { chart: { kind: "ring", value: sum } }).parts.map(
          ({ label, color }) => [label, color],
        ),
      );
    const all = colors(some);
    expect(all).toEqual({
      A: "blue",
      B: "orange",
      Alt: "aqua",
      "Ohne Angabe": "neutral",
      "Weitere (12)": "neutral",
    });
    expect(colors([part("b", 1)])).toEqual({ B: all.B });
    // Names of any other kind differ as well.
    const names = Array.from({ length: 8 }, (_, n) => part(`N${n}`, n));
    const { parts } = draw(names, {
      chart: { kind: "ring", value: sum },
      group: { fieldId: "name" },
    });
    expect(new Set(parts.map(({ color }) => color)).size).toBe(8);
  });

  it("have the numbers of their field, short in the drawing alone", () => {
    const { format } = draw([]);
    expect(format(1234.5)).toBe("1.234,50\u00a0€");
    expect(format(1234.5, true)).toBe("1.235\u00a0€");
    expect(format(12.5, true)).toBe("12,50\u00a0€");
    expect(format(2_345_678, true)).toBe("2,3\u00a0Mio.\u00a0€");
    const average = draw([], {
      chart: { kind: "bar", value: { ...sum, summary: "average" } },
    });
    expect(average.title).toBe("Preis im Durchschnitt je Art");
    expect(average.format(10 / 3)).toBe("3,33\u00a0€");
    const count = draw([], {
      chart: { kind: "bar", value: { summary: "count" } },
    });
    expect(count.title).toBe("Anzahl je Art");
    expect(count.format(1234)).toBe("1.234");
  });
});

describe("periods", () => {
  const months = [
    part("2026-11", 4),
    part("2027-02", 1),
    part(null, 7),
    part(null, 9, { combined: 3 }),
  ];
  const by = (kind: string, value: object = sum) => ({
    chart: { kind, value },
    group: { fieldId: "date", interval: "month" },
  });

  it("stand in their order, with those between them that have no entries", () => {
    const drawing = draw(months, by("column"));
    expect(shown(drawing)).toEqual([
      ["Früher (3)", 9],
      ["November 2026", 4],
      ["Dezember 2026", 0],
      ["Januar 2027", 0],
      ["Februar 2027", 1],
      ["Ohne Angabe", 7],
    ]);
    expect(drawing.title).toBe("Preis je Monat");
    // Named like one that has entries, so that pressing it asks for the right ones.
    expect(drawing.parts[2]).toMatchObject({
      key: '"2026-12"',
      short: "Dez. 26",
      count: 0,
    });
    // The other way around in the view, but time goes on in a chart.
    const down = { ...by("column").group, descending: true };
    expect(
      draw([months[1]!, months[0]!, ...months.slice(2)], {
        ...by("column"),
        group: down,
      }).parts,
    ).toEqual(drawing.parts);
  });

  it("leave a gap in averages, and are left out of a ring", () => {
    const average = draw(months, by("line", { ...sum, summary: "average" }));
    expect(average.parts[2]).toMatchObject({ count: 0, amount: null });
    expect(shown(draw(months, by("ring")))).toHaveLength(4);
  });

  it("are on a line, but not what is earlier or has no date", () => {
    const { parts } = draw(months, by("line"));
    expect(
      parts.filter(({ isAside }) => isAside).map(({ label }) => label),
    ).toEqual(["Früher (3)", "Ohne Angabe"]);
    const names = draw([part("a", 1), part(null, 2)], {
      chart: { kind: "line", value: sum },
    });
    expect(names.parts.some(({ isAside }) => isAside)).toBe(false);
  });

  it("are not filled up when there would be too many", () => {
    const far = [part("1999-01", 1), part("2027-01", 2)];
    expect(shown(draw(far, by("column")))).toHaveLength(2);
  });

  it("read short below the drawing", () => {
    const short = (value: string, interval: string) =>
      draw([part(value, 1)], {
        ...by("column"),
        group: { fieldId: "date", interval },
      }).parts[0]!.short;
    expect(short("2026-W53", "week")).toBe("KW 53/26");
    expect(short("2026-12-24", "day")).toBe("24.12.26");
    expect(short("2026", "year")).toBe("2026");
  });
});

it("has a second group in the same order in each part", () => {
  const secondGroups = [part("a", 3), part("b", 8), part(null, 1)];
  const drawing = draw(
    [
      part("2026-01", 4, {
        split: [part(0, 3), part(0, 0), { count: 0, amount: null }],
      }),
      part("2026-03", 8, {
        split: [{ count: 0, amount: null }, part(0, 8), part(0, null)],
      }),
    ],
    {
      chart: {
        kind: "column",
        value: sum,
        secondGroup: { fieldId: "single_select" },
      },
      group: { fieldId: "date", interval: "month" },
    },
    { secondGroups },
  );
  expect(drawing.title).toBe("Preis je Monat und Art");
  expect(
    drawing.series!.map(({ label, amount, color }) => [label, amount, color]),
  ).toEqual([
    ["B", 8, "orange"],
    ["A", 3, "blue"],
    ["Ohne Angabe", 1, "neutral"],
  ]);
  expect(
    drawing.parts.map(({ split }) => split!.map(({ amount }) => amount)),
  ).toEqual([
    [0, 3, 0],
    [0, 0, 0],
    // An entry without a value is not the same as none.
    [8, 0, null],
  ]);
});

it("is a single number with what it was made of", () => {
  const number = (value: object, filter = {}, count = 3) =>
    draw(
      [],
      { chart: { kind: "number", value }, ...filter },
      { count, amount: 5 },
    );
  expect(number(sum)).toMatchObject({
    title: "Preis",
    caption: "Preis aus 3 Einträgen",
    parts: [],
    total: { count: 3, amount: 5 },
  });
  expect(number(sum, {}, 1).caption).toBe("Preis aus 1 Eintrag");
  const filter = {
    match: "all",
    conditions: [{ fieldId: "name", comparison: "eq", values: ["x"] }],
  };
  expect(number({ summary: "count" }, { filter }).caption).toBe(
    "Einträge in „Weine“, gefiltert",
  );
});
