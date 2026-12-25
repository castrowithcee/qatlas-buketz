import { describe, expect, it } from "vitest";
import { VIEW_NAME_MAX_LENGTH } from "@/lib/views/rules";
import type { SourceField, SourceTable } from "./format";
import { resolveBaseMapping, type TargetField } from "./mapping";
import { nameOf } from "./take-views";
import { entriesInViews, translateView } from "./views";

const uuid = (n: number) =>
  `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
/** What the source calls n is n + 900 here. */
const here = (n: number) => uuid(n + 900);
const FOREIGN = uuid(777);

const link = { kind: "entry" as const, multiple: true, table: "other" };
const options = [{ id: uuid(41), name: "Neu" }];
const fields: SourceField[] = [
  { id: uuid(1), name: "Name", type: "text" },
  { id: uuid(2), name: "Preis", type: "number" },
  { id: uuid(3), name: "Teile", type: "link", link },
  { id: uuid(4), name: "Zustand", type: "single_select", options },
  { id: uuid(5), name: "Wer", type: "person" },
  { id: uuid(6), name: "Weg", type: "number" },
  {
    id: uuid(7),
    name: "Aufgabe",
    type: "link",
    link: { ...link, kind: "task", table: null },
  },
  { id: uuid(8), name: "Bild", type: "file" },
];
const tables: SourceTable[] = [
  { id: "own", name: "own", entryCount: 0, fields },
  { id: "other", name: "other", entryCount: 0, fields: [] },
];
const target = (field: SourceField): TargetField => ({
  id: field.id.replace("000000", "000009"),
  name: field.name,
  type:
    field.link?.table === null ? "text" : (field.type as TargetField["type"]),
  ...{ required: false, hasDefault: false },
  link:
    field.type === "link"
      ? { multiple: true, tableId: "t2", otherSideId: null }
      : null,
  options: (field.options ?? []).map(({ name }) => ({
    ...{ id: here(41), name, active: true },
  })),
});
const plan = resolveBaseMapping(
  { tables, folders: [], persons: [{ id: uuid(51), name: "Max" }] },
  [
    {
      ...{ kind: "field", table: "own", field: null, source: uuid(6) },
      ...{ action: "skip", target: null, type: null },
    },
  ],
  {
    tables: [
      {
        ...{ id: "t1", name: "own" },
        fields: fields.filter(({ id }) => id !== uuid(6)).map(target),
      },
      { id: "t2", name: "other", fields: [] },
    ],
    persons: [{ id: here(51), name: "Max" }],
    origins: new Map(),
  },
);
const own = plan.tables.get("own")!;
const translate = (options: Record<string, unknown>) =>
  translateView({ options }, own, {
    plan,
    entry: (table, id) =>
      table === "other" && id === uuid(61) ? here(61) : undefined,
  });
const condition = (n: number, ...values: unknown[]) => ({
  ...{ fieldId: uuid(n), comparison: "eq", values },
});

describe("a view of the source", () => {
  it("names the fields, options, persons and entries that are here", () => {
    const { options, isWhole } = translate({
      filter: {
        match: "any",
        conditions: [
          condition(4, uuid(41), null),
          {
            match: "all",
            conditions: [condition(3, uuid(61)), condition(5, uuid(51), "ich")],
          },
          { ...condition(2, 0), comparison: "gt" },
        ],
      },
      sort: [{ fieldId: uuid(2), descending: true }],
      group: { fieldId: uuid(4) },
      fields: [uuid(3), uuid(2)],
      widths: { [uuid(2)]: 200 },
      summaries: { [uuid(2)]: "sum" },
      imageField: uuid(8),
      cardSize: "large",
      chart: {
        kind: "bar",
        value: { summary: "average", fieldId: uuid(2) },
        secondGroup: { fieldId: uuid(5) },
      },
    });
    expect(isWhole).toBe(true);
    const at = (n: number, ...values: unknown[]) => ({
      ...condition(n, ...values),
      fieldId: here(n),
    });
    expect(options).toEqual({
      filter: {
        match: "any",
        conditions: [
          at(4, here(41), null),
          {
            match: "all",
            conditions: [at(3, here(61)), at(5, here(51), "ich")],
          },
          { ...at(2, 0), comparison: "gt" },
        ],
      },
      sort: [{ fieldId: here(2), descending: true }],
      group: { fieldId: here(4) },
      fields: [here(3), here(2)],
      widths: { [here(2)]: 200 },
      summaries: { [here(2)]: "sum" },
      imageField: here(8),
      cardSize: "large",
      chart: {
        kind: "bar",
        value: { summary: "average", fieldId: here(2) },
        secondGroup: { fieldId: here(5) },
      },
    });
  });

  it("keeps no id that has no counterpart here", () => {
    const { options, isWhole } = translate({
      filter: {
        match: "all",
        conditions: [
          condition(6, 1),
          condition(777, "x"),
          { match: "any", conditions: [condition(4, FOREIGN)] },
          condition(3, FOREIGN, uuid(61)),
          condition(5, FOREIGN),
          // It came as text, so nobody finds anything by an id.
          condition(7, FOREIGN),
          condition(1, "Text"),
        ],
      },
      sort: [{ fieldId: FOREIGN, descending: false }],
      group: { fieldId: uuid(6) },
      fields: [FOREIGN, uuid(2)],
      widths: { [FOREIGN]: 200 },
      summaries: { [uuid(6)]: "sum" },
      imageField: FOREIGN,
      chart: {
        kind: "column",
        value: { summary: "sum", fieldId: uuid(6) },
        secondGroup: { fieldId: FOREIGN },
      },
    });
    expect(isWhole).toBe(false);
    expect(JSON.stringify(options)).not.toContain(FOREIGN);
    expect(options).toEqual({
      filter: {
        match: "all",
        conditions: [
          { ...condition(3, here(61)), fieldId: here(3) },
          { ...condition(1, "Text"), fieldId: here(1) },
        ],
      },
      ...{ sort: [], group: null, fields: [here(2)] },
      ...{ widths: {}, summaries: {} },
      chart: { kind: "column", value: { summary: "count" } },
    });
  });

  describe("with a condition on a lookup", () => {
    const lookup = (n: number, read: number): SourceField => ({
      ...{ id: uuid(n), name: `L${n}`, type: "lookup" },
      lookup: { link: uuid(3), aggregation: "list", field: uuid(read) },
    });
    const self = {
      ...fields[2]!,
      link: { kind: "entry" as const, multiple: true, table: "own" },
    };
    const values = (
      sources: SourceField[],
      on: number,
      value: string,
      /** What the lookup in the base reads. */
      reads?: { n: number; type: TargetField["type"] },
    ) => {
      const all = [...fields.filter((one) => one !== fields[2]), self];
      const own = [...all, ...sources];
      const made = resolveBaseMapping(
        { tables: [{ ...tables[0]!, fields: own }], folders: [], persons: [] },
        [],
        {
          tables: [
            {
              ...{ id: "t1", name: "own" },
              fields: own.map((one) => ({
                ...target(one),
                ...(one.type === "link" && {
                  link: { multiple: true, tableId: "t1", otherSideId: null },
                }),
                ...(one.type === "lookup" &&
                  reads && {
                    lookup: {
                      ...{ linkFieldId: here(3), aggregation: "list" as const },
                      target: {
                        ...{ baseId: "b", tableId: "t1", type: reads.type },
                        fieldId: here(reads.n),
                      },
                    },
                  }),
              })),
            },
          ],
          persons: [],
          origins: new Map(),
        },
      );
      const { options } = translateView(
        {
          options: {
            filter: { match: "all", conditions: [condition(on, value)] },
          },
        },
        made.tables.get("own")!,
        { plan: made, entry: () => undefined },
      );
      return options!.filter!.conditions.flatMap((one) =>
        "values" in one ? one.values : [],
      );
    };

    it("ends when lookups read themselves or each other", () => {
      const type = "text" as const;
      expect(values([lookup(9, 9)], 9, "x", { n: 9, type })).toEqual([]);
      const both = [lookup(9, 10), lookup(10, 9)];
      expect(values(both, 9, "x", { n: 10, type })).toEqual([]);
    });

    it("takes values only when the lookup here reads the same", () => {
      const text = { n: 1, type: "text" as const };
      const option = { n: 4, type: "single_select" as const };
      expect(values([lookup(9, 1)], 9, "x", text)).toEqual(["x"]);
      expect(values([lookup(9, 1)], 9, "x", option)).toEqual([]);
      expect(values([lookup(9, 1)], 9, "x")).toEqual([]);
      expect(values([lookup(9, 4)], 9, uuid(41), option)).toEqual([here(41)]);
      expect(values([lookup(9, 4)], 9, uuid(41), text)).toEqual([]);
    });
  });

  it.each([
    { filter: 7 },
    { filter: { conditions: [7] } },
    { fields: "x" },
    { widths: { [uuid(2)]: "breit" } },
    { colors: {} },
  ])("is left out when it is not as the API has them: %j", (options) => {
    expect(translate(options)).toEqual({ options: null, isWhole: false });
  });

  it("tells which entries it names", () => {
    const view = {
      ...{ id: "v", name: "V", shared: true, presentation: "table" as const },
      options: { filter: { conditions: [condition(3, uuid(61), FOREIGN)] } },
    };
    expect([...entriesInViews([{ view, table: own }], plan)]).toEqual([
      ["other", new Set([uuid(61), FOREIGN])],
    ]);
  });

  it("has a name that can be stored, also where it is cut", () => {
    const name = nameOf({ name: `${"a".repeat(VIEW_NAME_MAX_LENGTH - 1)}🙂` });
    expect(name).toHaveLength(VIEW_NAME_MAX_LENGTH);
    expect(name.isWellFormed()).toBe(true);
    expect(nameOf({ name: " Meine \n Ansicht " })).toBe("Meine Ansicht");
  });
});
