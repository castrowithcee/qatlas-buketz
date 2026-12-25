import { describe, expect, it } from "vitest";
import type { SourceField, SourceTable } from "./format";
import { resolveBaseMapping, type TargetField } from "./mapping";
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
});
