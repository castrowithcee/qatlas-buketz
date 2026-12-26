import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ApiError } from "../errors";
import { decodeCursor, encodeCursor, parseQuery } from "../query";
import {
  baseEntryCursorSchema,
  baseEntryFields,
  baseEntryListQuerySchema,
  baseEntryOrder,
  baseEntrySort,
  baseEntrySummaryQuerySchema,
} from "./base-entry-query";

const [a, b] = [randomUUID(), randomUUID()];
const url = (query: Record<string, string>) =>
  new URL(`http://app.test/?${new URLSearchParams(query)}`);
const list = (query: Record<string, string>) =>
  parseQuery(baseEntryListQuerySchema, url(query));
const failure = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof ApiError) return error.init;
    throw error;
  }
  throw new Error("did not fail");
};

describe("filter", () => {
  const filter = (value: unknown) =>
    list({ filter: JSON.stringify(value) }).filter;

  it("takes a value, a list or comparisons", () => {
    const text = `50 % "a_b" \\ 'c'`;
    expect(
      filter({ [a]: [text, null], [b]: { gte: 0, lt: 5, ne: [1, null] } }),
    ).toEqual([
      { fieldId: a, comparison: "eq", values: [text, null] },
      { fieldId: b, comparison: "gte", values: [0] },
      { fieldId: b, comparison: "lt", values: [5] },
      { fieldId: b, comparison: "ne", values: [1, null] },
    ]);
    expect(filter({ [a]: null, [b]: false })).toEqual([
      { fieldId: a, comparison: "eq", values: [null] },
      { fieldId: b, comparison: "eq", values: [false] },
    ]);
  });

  it("names what is wrong", () => {
    expect(failure(() => list({ filter: "{" }))).toMatchObject({
      status: 400,
      field: "filter",
    });
    expect(failure(() => filter([1])).field).toBe("filter");
    expect(failure(() => filter({ name: 1 })).field).toBe("filter.name");
    const unknown = failure(() => filter({ [a]: { like: "x" } }));
    expect(unknown.field).toBe("filter");
    expect(unknown.message).toContain(`'${a}': Unknown comparison 'like'`);
  });

  it("takes the form of a saved view, with one level of groups", () => {
    const one = { fieldId: a, comparison: "eq", values: [1, null] };
    const nested = {
      match: "any",
      conditions: [one, { match: "all", conditions: [one, one] }],
    };
    expect(filter(nested)).toEqual(nested);
    for (const wrong of [
      { ...nested, match: "none" },
      { match: "any", conditions: [{ ...one, values: 1 }] },
      { match: "any", conditions: [nested] },
      { ...nested, [a]: 1 },
      { match: "any", conditions: Array(51).fill(one) },
      {
        match: "any",
        conditions: [one, { match: "all", conditions: Array(50).fill(one) }],
      },
    ]) {
      expect(failure(() => filter(wrong)).field, JSON.stringify(wrong)).toMatch(
        /^filter/,
      );
    }
    expect(failure(() => filter({ ...nested, match: "none" })).field).toBe(
      "filter.match",
    );
  });

  it("of 20 conditions stays below 8 KB", () => {
    const conditions = Object.fromEntries(
      Array.from({ length: 20 }, () => [
        randomUUID(),
        [randomUUID(), randomUUID(), randomUUID()],
      ]),
    );
    expect(
      url({ filter: JSON.stringify(conditions) }).href.length,
    ).toBeLessThan(8000);
    expect(filter(conditions)).toHaveLength(20);
  });
});

describe("sort", () => {
  it("has a direction for each field", () => {
    const { sort, order } = list({
      sort: `values.${a},values.${b.toUpperCase()}`,
      order: "desc",
    });
    expect(baseEntrySort(sort, order)).toEqual([
      { fieldId: a, descending: true },
      { fieldId: b, descending: false },
    ]);
    expect(baseEntrySort()).toEqual([]);
  });

  it("refuses unknown names and directions", () => {
    for (const [query, field] of [
      [{ sort: "name" }, "sort"],
      [{ sort: `values.${a}; DROP` }, "sort"],
      [{ sort: Array(6).fill(`values.${a}`).join(",") }, "sort"],
      [{ order: "desc" }, "order"],
      [{ sort: `values.${a}`, order: "asc,desc" }, "order"],
      [{ sort: `values.${a}`, order: "up" }, "order"],
    ] as const) {
      expect(failure(() => list({ ...query })).field).toBe(field);
    }
  });

  it("owns its cursor, like the table", () => {
    const sort = [{ fieldId: a, descending: true }];
    const cursor = encodeCursor({
      table: b,
      order: baseEntryOrder(sort),
      keys: [null],
      position: "1.5",
      id: a,
    });
    expect(decodeCursor(cursor, baseEntryCursorSchema(b, sort))).toMatchObject({
      keys: [null],
    });
    for (const schema of [
      baseEntryCursorSchema(a, sort),
      baseEntryCursorSchema(b, []),
      baseEntryCursorSchema(b, [{ fieldId: a, descending: false }]),
    ]) {
      expect(failure(() => decodeCursor(cursor, schema)).field).toBe("cursor");
    }
  });
});

describe("fields", () => {
  it("always have the name, and only the values that are named", () => {
    const picked = (text?: string) => {
      const { fields, ...rest } = baseEntryFields(text);
      return { fields: [...new Set(fields)].sort(), ...rest };
    };
    expect(picked()).toEqual({
      fields: [
        "files",
        "formulas",
        "id",
        "links",
        "lookups",
        "name",
        "values",
        "version",
        "withoutAccount",
      ],
    });
    expect(picked("id")).toEqual({ fields: ["id", "name"], fieldIds: [] });
    expect(picked("links")).toEqual({ fields: ["links", "name"] });
    expect(picked("lookups")).toEqual({ fields: ["lookups", "name"] });
    expect(picked(`id,values.${a}`)).toEqual({
      fields: ["files", "formulas", "id", "links", "lookups", "name", "values"],
      fieldIds: [a],
    });
    expect(picked(`values,values.${a}`)).toEqual({
      fields: ["files", "formulas", "links", "lookups", "name", "values"],
    });
    expect(failure(() => list({ fields: "id,secret" })).field).toBe("fields");
  });
});

describe("summary", () => {
  const summary = (query: Record<string, string>) =>
    parseQuery(baseEntrySummaryQuerySchema, url(query));

  it("takes the chart of a saved view with its group", () => {
    const chart = (parts: unknown) => summary({ chart: JSON.stringify(parts) });
    const value = { summary: "sum", fieldId: b };
    const group = { fieldId: a, interval: "week" };
    const secondGroup = { fieldId: b };
    expect(chart({ kind: "column", value, group, secondGroup })).toEqual({
      chart: {
        value,
        groupBy: [
          { ...group, most: 50 },
          { ...secondGroup, most: 8 },
        ],
      },
    });
    for (const [parts, field] of [
      [{ value, group }, "chart.kind"],
      [{ kind: "column", value: { summary: "sum" }, group }, "chart.value"],
      [{ kind: "column", value, group: { fieldId: "x" } }, "chart.group"],
      [{ kind: "column", value, colour: "red" }, "chart"],
      [[], "chart"],
      ["column", "chart"],
    ] as const) {
      expect(
        failure(() => chart(parts)).field,
        JSON.stringify(parts),
      ).toContain(field);
    }
    const count = { kind: "number", value: { summary: "count" } };
    for (const other of ["groupBy", "summarize"]) {
      const both = { chart: JSON.stringify(count), [other]: `values.${a}` };
      expect(failure(() => summary(both)).field, other).toBe("chart");
    }
  });

  it("knows an interval only with a field to group by", () => {
    expect(failure(() => summary({ interval: "month" })).field).toBe(
      "interval",
    );
    expect(
      failure(() => summary({ groupBy: `values.${a}`, interval: "quarter" }))
        .field,
    ).toBe("interval");
    expect(failure(() => summary({ groupBy: a })).field).toBe("groupBy");
    expect(failure(() => summary({ summarize: a })).field).toBe("summarize");
    expect(summary({ groupBy: `values.${a}`, interval: "month" })).toEqual({
      groupBy: `values.${a}`,
      interval: "month",
    });
  });
});
