import { describe, expect, it } from "vitest";
import type { BaseFieldType } from "@/lib/fields/value";
import type { EntryField } from "./entry";
import { checkFilter } from "./entry-filter";
import type { BaseViewPresentation } from "./rules";
import {
  baseViewOptionsSchema,
  chartQuery,
  comparisonsFor,
  entryField,
  filterFor,
  namedPeople,
  resolveBaseViewOptions,
  summariesFor,
  withChart,
  type BaseViewSource,
} from "./view-options";

const id = (n: number) =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const types = {
  name: "text",
  notes: "long_text",
  amount: "number",
  day: "date",
  kind: "single_select",
  owner: "person",
  editor: "updated_by",
  link: "link",
  files: "file",
} satisfies Record<string, BaseFieldType>;
const ids = Object.fromEntries(
  [...Object.keys(types), "names", "hidden"].map((name, n) => [name, id(n)]),
) as Record<keyof typeof types | "names" | "hidden", string>;
const fields: EntryField[] = [
  ...Object.entries(types).map(([name, type]) => ({
    id: ids[name as keyof typeof types],
    type,
  })),
  {
    id: ids.names,
    type: "lookup",
    lookup: { aggregation: "list", fieldId: id(900), type: "text" },
  },
  { id: ids.hidden, type: "lookup", lookup: null },
];
const [option, person, missing] = [id(100), id(200), id(999)];
const source: BaseViewSource = {
  fields,
  optionIds: new Map([[ids.kind, new Set([option])]]),
  gone: new Set([`${ids.owner}:${missing}`]),
};
const parse = (options: object) => baseViewOptionsSchema.parse(options);
const resolve = (options: object, presentation?: BaseViewPresentation) =>
  resolveBaseViewOptions(parse(options), source, presentation);
const when = (
  fieldId: string,
  comparison: string,
  ...values: (string | number | boolean | null)[]
) => ({ fieldId, comparison, values });

describe("the options of a view", () => {
  it("show everything without a choice", () => {
    expect(parse({})).toEqual({
      filter: { match: "all", conditions: [] },
      sort: [],
      group: null,
      fields: null,
      widths: {},
      summaries: {},
    });
    expect(resolve({})).toEqual({ options: parse({}), ignored: [] });
  });

  it("are refused in any other shape", () => {
    const sort = { fieldId: ids.name, descending: false };
    for (const wrong of [
      { colour: "red" },
      { fields: ["Name"] },
      { fields: [ids.name, ids.name.toUpperCase()] },
      { sort: [sort, sort] },
      { widths: { [ids.name]: 1 } },
      { summaries: { [ids.name]: "median" } },
      { imageField: "Bild" },
      { cardSize: "huge" },
      { chart: { kind: "column" } },
      { chart: { kind: "pie", value: { summary: "count" } } },
      { chart: { kind: "bar", value: { summary: "sum" } } },
      {
        chart: { kind: "bar", value: { summary: "max", fieldId: ids.amount } },
      },
      { chart: { kind: "bar", value: { summary: "count" }, colour: "red" } },
      { filter: { conditions: [when(ids.amount, "gt", 1, 2)] } },
      { filter: { conditions: [when(ids.amount, "gt", null)] } },
      { filter: { conditions: [when(ids.name, "eq", "\0")] } },
      { filter: { conditions: [when(ids.name, "eq", "a".repeat(30_000))] } },
    ]) {
      expect(
        baseViewOptionsSchema.safeParse(wrong).success,
        JSON.stringify(wrong).slice(0, 200),
      ).toBe(false);
    }
  });

  it("stay as they are while the table has everything", () => {
    const stored = parse({
      filter: {
        match: "any",
        conditions: [
          when(ids.kind, "eq", option, null),
          {
            match: "all",
            conditions: [
              when(ids.amount, "gte", 0),
              when(ids.owner, "ne", "ich", person),
              when(ids.link, "eq", missing),
              when(ids.files, "ne", null),
              when(ids.hidden, "gt", "anything"),
            ],
          },
        ],
      },
      sort: [{ fieldId: ids.link, descending: true }],
      group: { fieldId: ids.day, interval: "month", descending: true },
      fields: [ids.names, ids.amount],
      widths: { [ids.name]: 300 },
      summaries: { [ids.amount]: "average", [ids.names]: "count" },
      imageField: ids.files,
      cardSize: "large",
    });
    const { options, ignored } = resolve(stored);
    expect(ignored).toEqual([]);
    expect(options).toEqual(stored);
  });

  it("leave out what is gone, name it and keep the rest", () => {
    const { options, ignored } = resolve({
      filter: {
        match: "any",
        conditions: [
          when(missing, "eq", "a"),
          when(ids.kind, "eq", missing, option),
          { match: "all", conditions: [when(ids.owner, "eq", missing)] },
          when(ids.names, "contains", "a"),
          when(ids.files, "eq", missing),
          when(ids.name, "contains", "a"),
        ],
      },
      sort: [
        { fieldId: missing, descending: false },
        { fieldId: ids.names, descending: false },
        { fieldId: ids.files, descending: false },
        { fieldId: ids.amount, descending: false },
      ],
      group: { fieldId: ids.notes },
      fields: [missing, ids.name, ids.day],
      widths: { [missing]: 100, [ids.day]: 100 },
      summaries: { [missing]: "count", [ids.day]: "sum" },
    });
    expect(options).toEqual(
      parse({
        filter: {
          match: "any",
          conditions: [
            when(ids.kind, "eq", option),
            when(ids.name, "contains", "a"),
          ],
        },
        sort: [{ fieldId: ids.amount, descending: false }],
        fields: [ids.day],
        widths: { [ids.day]: 100 },
      }),
    );
    expect(ignored).toEqual([
      { key: "filter", fieldId: missing },
      { key: "filter", fieldId: ids.kind, value: missing },
      { key: "filter", fieldId: ids.owner, value: missing },
      { key: "filter", fieldId: ids.names },
      { key: "filter", fieldId: ids.files, value: missing },
      { key: "sort", fieldId: missing },
      { key: "sort", fieldId: ids.names },
      { key: "sort", fieldId: ids.files },
      { key: "group", fieldId: ids.notes },
      { key: "fields", fieldId: missing },
      { key: "widths", fieldId: missing },
      { key: "summaries", fieldId: missing, value: "count" },
      { key: "summaries", fieldId: ids.day, value: "sum" },
    ]);
    expect(resolve(options)).toEqual({ options, ignored: [] });
  });

  it("group a field without periods by its values", () => {
    const { options, ignored } = resolve({
      group: { fieldId: ids.kind, interval: "month" },
    });
    expect(options.group).toEqual({ fieldId: ids.kind });
    expect(ignored).toEqual([
      { key: "group", fieldId: ids.kind, value: "month" },
    ]);
    expect(resolve({ group: { fieldId: ids.files } }).ignored).toEqual([
      { key: "group", fieldId: ids.files },
    ]);
  });
});

describe("a gallery", () => {
  it("loses an image field that is gone or holds something else", () => {
    for (const fieldId of [missing, ids.name]) {
      const stored = { imageField: fieldId, cardSize: "small" };
      expect(resolve(stored, "gallery")).toEqual({
        options: parse({ cardSize: "small" }),
        ignored: [{ key: "imageField", fieldId }],
      });
    }
  });
});

describe("a board", () => {
  const by = (fieldId: string) =>
    resolve({ group: { fieldId, descending: true } }, "board");

  it("has a column for each option or person of one field", () => {
    for (const fieldId of [ids.kind, ids.owner]) {
      expect(by(fieldId)).toEqual({
        options: parse({ group: { fieldId, descending: true } }),
        ignored: [],
      });
    }
  });

  it("names a group that is missing, gone or no longer fits", () => {
    expect(resolve({}, "board").ignored).toEqual([
      { key: "group", fieldId: null },
    ]);
    // Nobody can move an entry between those who changed it last.
    for (const fieldId of [missing, ids.amount, ids.editor, ids.names]) {
      expect(by(fieldId)).toEqual({
        options: parse({}),
        ignored: [{ key: "group", fieldId }],
      });
    }
    const amount = { group: { fieldId: ids.amount } };
    expect(resolve(amount, "table").ignored).toEqual([]);
  });
});

describe("a chart", () => {
  const chart = {
    kind: "column",
    value: { summary: "sum", fieldId: ids.amount },
    secondGroup: { fieldId: ids.day, interval: "week" },
  };

  it("stays as it is while the table has everything", () => {
    const stored = { group: { fieldId: ids.link }, chart };
    expect(resolve(stored, "chart")).toEqual({
      options: parse(stored),
      ignored: [],
    });
    expect(resolve({}, "chart").ignored).toEqual([]);
  });

  it("counts without its value and names what is gone or no longer fits", () => {
    const { options, ignored } = resolve(
      {
        chart: {
          kind: "line",
          value: { summary: "average", fieldId: ids.day },
          secondGroup: { fieldId: ids.names },
        },
      },
      "chart",
    );
    expect(options.chart).toEqual({
      kind: "line",
      value: { summary: "count" },
    });
    expect(ignored).toEqual([
      { key: "chartValue", fieldId: ids.day, value: "average" },
      { key: "secondGroup", fieldId: ids.names },
    ]);
    const second = { fieldId: ids.kind, interval: "week" };
    const kept = resolve({ chart: { ...chart, secondGroup: second } }, "table");
    expect(kept.options.chart!.secondGroup).toEqual({ fieldId: ids.kind });
    expect(kept.ignored).toEqual([
      { key: "secondGroup", fieldId: ids.kind, value: "week" },
    ]);
  });

  it("counts entries as columns without a choice", () => {
    const shown = (
      options: object,
      offered = fields,
      presentation: BaseViewPresentation = "chart",
    ) => withChart(parse(options), offered, presentation);
    const count = { kind: "column", value: { summary: "count" } };
    expect(shown({})).toEqual(
      parse({ chart: count, group: { fieldId: ids.kind } }),
    );
    const byDate = fields.filter(
      ({ type }) => type !== "single_select" && type !== "person",
    );
    expect(shown({ chart }, byDate)).toEqual(
      parse({ chart, group: { fieldId: ids.day, interval: "month" } }),
    );
    expect(shown({}, fields.slice(0, 1)).group).toBeNull();
    const group = { fieldId: ids.link };
    expect(shown({ group }).group).toEqual(group);
    const number = { chart: { ...count, kind: "number" } };
    expect(shown(number)).toEqual(parse(number));
    expect(shown({}, fields, "board")).toEqual(parse({}));
  });

  it("asks for the groups that its kind draws", () => {
    const asked = (kind: string) =>
      chartQuery(
        parse({ group: { fieldId: ids.link }, chart: { ...chart, kind } }),
      ).groupBy.map(({ fieldId, most }) => [fieldId, most]);
    const link = [ids.link, 50];
    for (const kind of ["column", "bar", "line"]) {
      expect(asked(kind), kind).toEqual([link, [ids.day, 8]]);
    }
    expect(asked("ring")).toEqual([[ids.link, 8]]);
    expect(asked("number")).toEqual([]);
    expect(chartQuery(parse({ chart }))).toEqual({
      value: chart.value,
      groupBy: [],
    });
  });
});

describe("a filter with 'ich'", () => {
  const { filter } = parse({
    filter: {
      match: "any",
      conditions: [
        when(ids.owner, "eq", "ich", person),
        when(ids.name, "eq", "ich"),
        { match: "all", conditions: [when(ids.editor, "ne", "ich")] },
      ],
    },
  });

  it("asks for the account that reads, in the fields for people alone", () => {
    const asked = filterFor(person, filter, fields);
    expect(asked.conditions).toEqual([
      when(ids.owner, "eq", person, person),
      when(ids.name, "eq", "ich"),
      { match: "all", conditions: [when(ids.editor, "ne", person)] },
    ]);
    expect(checkFilter(asked, fields, new Map()).status).toBe("ok");
    expect(checkFilter(filter, fields, new Map()).status).toBe("invalid");
  });

  it("names nobody else", () => {
    expect(namedPeople(filter, fields)).toEqual([
      { fieldId: ids.owner, accountId: person },
    ]);
  });
});

describe("a button", () => {
  it("can be shown or hidden and nothing else", () => {
    const button: EntryField = { id: id(500), type: "button" };
    expect(comparisonsFor(button)).toEqual([]);
    expect(summariesFor(button)).toEqual([]);
    const { options, ignored } = resolveBaseViewOptions(
      parse({
        fields: [button.id],
        sort: [{ fieldId: button.id, descending: false }],
        group: { fieldId: button.id },
        filter: { match: "all", conditions: [when(button.id, "eq", null)] },
      }),
      { ...source, fields: [...fields, button] },
    );
    expect(options.fields).toEqual([button.id]);
    expect(options.sort).toEqual([]);
    expect(options.group).toBeNull();
    expect(options.filter.conditions).toEqual([]);
    expect(ignored.map(({ key }) => key)).toEqual(["filter", "sort", "group"]);
  });
});

describe("a field", () => {
  it("offers what its values can be compared by and come to", () => {
    const offered = (name: keyof typeof ids) => {
      const field = fields.find((entry) => entry.id === ids[name])!;
      return [comparisonsFor(field).length, summariesFor(field)];
    };
    expect(offered("name")).toEqual([3, ["count"]]);
    expect(offered("amount")).toEqual([
      6,
      ["count", "sum", "average", "min", "max"],
    ]);
    expect(offered("day")).toEqual([6, ["count", "min", "max"]]);
    expect(offered("kind")).toEqual([2, ["count"]]);
    expect(offered("names")).toEqual([2, ["count"]]);
    // Offering less would tell something of what is hidden.
    expect(offered("hidden")).toEqual([
      7,
      ["count", "sum", "average", "min", "max"],
    ]);
  });

  it("is read from the one that listBaseFields tells", () => {
    const lookup = { linkFieldId: ids.link, target: null };
    const as = (aggregation: "count" | null) =>
      entryField({
        id: ids.names,
        type: "lookup",
        lookup: { ...lookup, aggregation },
      }).lookup;
    expect(as("count")).toEqual({
      aggregation: "count",
      fieldId: null,
      type: null,
    });
    expect(as(null)).toBeNull();
  });
});
