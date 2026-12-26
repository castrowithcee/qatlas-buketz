import { describe, expect, it } from "vitest";
import { fieldsAfter, newlyIgnored } from "./conversion-views";
import type { EntryField } from "./entry";
import { baseViewOptionsSchema } from "./view-options";

const id = (n: number) =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [amount, twice, link, sum, other] = [1, 2, 3, 4, 5].map(id) as [
  string,
  string,
  string,
  string,
  string,
];
const NUMBER = { kind: "number", format: { kind: "plain" } } as const;
const TEXT = { kind: "text" } as const;
const fields: EntryField[] = [
  { id: amount, type: "number" },
  { id: twice, type: "formula", result: NUMBER, kept: true },
  { id: link, type: "link" },
  {
    id: sum,
    type: "lookup",
    lookup: { aggregation: "list", fieldId: amount, type: "number" },
  },
  { id: other, type: "number" },
];
const source = (of: EntryField[]) => ({
  fields: of,
  optionIds: new Map<string, Set<string>>(),
  gone: new Set<string>(),
});
const after = fieldsAfter(
  fields,
  { id: amount, type: "text" },
  { writes: [], unavailable: [twice] },
);

describe("the fields after a conversion", () => {
  it("have the new type, also at a lookup, and lack what is unavailable", () => {
    expect(after).toEqual([
      { id: amount, type: "text" },
      { id: link, type: "link" },
      {
        id: sum,
        type: "lookup",
        lookup: { aggregation: "list", fieldId: amount, type: "text" },
      },
      { id: other, type: "number" },
    ]);
  });

  it("have the new results of formulas", () => {
    const write = { id: twice, result: TEXT, stored: false };
    const [, formula] = fieldsAfter(
      fields,
      { id: amount, type: "text" },
      { writes: [write as never], unavailable: [] },
    );
    expect(formula).toMatchObject({ result: TEXT, kept: false });
  });
});

describe("what a view leaves out afterwards", () => {
  const lacks = (options: object) =>
    newlyIgnored(
      baseViewOptionsSchema.parse(options),
      source(fields),
      source(after),
    ).map(({ key, fieldId }) => [key, fieldId]);

  it("is a comparison and a summary that the new type does not have", () => {
    expect(
      lacks({
        filter: {
          conditions: [
            { fieldId: amount, comparison: "gt", values: [5] },
            { fieldId: other, comparison: "gt", values: [5] },
          ],
        },
        summaries: { [amount]: "sum", [other]: "sum" },
      }),
    ).toEqual([
      ["filter", amount],
      ["summaries", amount],
    ]);
  });

  it("is an order by a formula that is gone, but neither its column nor what was missing before", () => {
    expect(
      lacks({
        sort: [{ fieldId: twice, descending: true }],
        fields: [amount, twice],
        widths: { [twice]: 100 },
        filter: {
          conditions: [{ fieldId: id(99), comparison: "gt", values: [5] }],
        },
      }),
    ).toEqual([["sort", twice]]);
  });

  it("is the value and the second group of a chart", () => {
    const value = { summary: "sum", fieldId: amount };
    const secondGroup = { fieldId: twice };
    expect(lacks({ chart: { kind: "bar", value, secondGroup } })).toEqual([
      ["chartValue", amount],
      ["secondGroup", twice],
    ]);
  });

  it("is the group of a board, which a list keeps", () => {
    const kind = { ...fields[0]!, id: id(98), type: "single_select" as const };
    const options = baseViewOptionsSchema.parse({
      group: { fieldId: kind.id },
    });
    const lacking = (presentation: "board" | "list") =>
      newlyIgnored(
        options,
        source([kind]),
        source([{ ...kind, type: "text" }]),
        presentation,
      );
    expect(lacking("board")).toEqual([{ key: "group", fieldId: kind.id }]);
    expect(lacking("list")).toEqual([]);
  });

  it("is nothing when all still fits", () => {
    expect(lacks({ sort: [{ fieldId: amount, descending: false }] })).toEqual(
      [],
    );
  });
});
