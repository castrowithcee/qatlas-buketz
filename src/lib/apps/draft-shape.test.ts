import { describe, expect, it } from "vitest";
import type { EntryField } from "@/lib/bases/entry";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import { drawnBlock, drawnView, toAppValue } from "./draft-shape";
import type { AppSource, AppView } from "./format";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const fields: EntryField[] = [
  { id: id(1), type: "text" },
  { id: id(2), type: "number" },
  { id: id(3), type: "button" },
  {
    id: id(4),
    type: "formula",
    result: { kind: "number", format: { kind: "plain" } },
    kept: false,
  },
  { id: id(5), type: "single_select" },
];
const view = (presentation: AppView["presentation"], options: object) => ({
  tableId: id(0),
  name: "View",
  presentation,
  options: baseViewOptionsSchema.parse(options),
});
const draw = (of: AppView) => drawnView(of, of.options, fields);

describe("a view of a draft", () => {
  it("shows the fields of its copy and compares only what can be compared", () => {
    const shown = [id(1), id(2), id(3), id(4)];
    const drawn = draw(
      view("table", {
        fields: shown,
        sort: [
          { fieldId: id(4), descending: false },
          { fieldId: id(2), descending: true },
        ],
        summaries: { [id(4)]: "sum", [id(2)]: "sum" },
      }),
    )!;
    expect(drawn.listed).toEqual([id(1), id(2), id(4)]);
    expect(drawn.options).toMatchObject({
      sort: [{ fieldId: id(2), descending: true }],
      summaries: { [id(2)]: "sum" },
    });
    expect(drawn.options.summaries).not.toHaveProperty(id(4));
  });

  it("gives a chart its drawn fields alone, and none without one of them", () => {
    const chart = (value: string) =>
      draw(
        view("chart", {
          fields: [id(1)],
          group: { fieldId: id(5) },
          chart: { kind: "column", value: { summary: "sum", fieldId: value } },
        }),
      );
    expect(chart(id(2))!.listed).toEqual([id(5), id(2)]);
    expect(chart(id(2))!.options.fields).toEqual([]);
    expect(chart(id(4))).toBeNull();
    expect(chart(id(1))).toBeNull();
  });
});

describe("a block of a draft", () => {
  const block = {
    id: "abcdefghijkl",
    ...{ x: 0, y: 0, w: 1, h: 1 },
    type: "field" as const,
    fieldId: id(2),
    editable: true,
  };
  const editable = (fixed: string[]) =>
    drawnBlock(block, id(0), {
      view: () => null,
      field: (_, key) => fields.find((field) => field.id === key),
      lookOf: () => ({ name: "" }),
      source: { tables: new Map() } as unknown as AppSource,
      fixed: new Set(fixed),
    })!.block;

  it("is not editable in a field that says whose an entry is", () => {
    expect(editable([])).toHaveProperty("editable", true);
    expect(editable([id(2)])).not.toHaveProperty("editable");
  });
});

describe("a form of a draft", () => {
  const form = {
    id: "abcdefghijkl",
    ...{ x: 0, y: 0, w: 1, h: 1 },
    ...{ type: "form" as const, tableId: id(0) },
    fields: [
      { fieldId: id(1), label: "Titel" },
      { fieldId: id(5), required: true },
    ],
    presets: [{ fieldId: id(2), value: 4711 }],
  };
  const options = [{ id: "a", name: "A", color: "red" }];
  const drawn = (demanded: string[]) =>
    drawnBlock(form, undefined, {
      view: () => null,
      field: (_, key) => fields.find((field) => field.id === key),
      lookOf: (key) => ({ name: key, ...(key === id(5) && { options }) }),
      source: {
        tables: new Map([[id(0), { demanded: new Set(demanded) }]]),
      } as unknown as AppSource,
      fixed: new Set(),
    })!.block;

  it("tells what its fields take and nothing of its fixed values", () => {
    const block = drawn([id(1), id(2)]);
    expect(block).toMatchObject({
      fields: [
        { fieldId: id(1), name: "Titel", type: "text", required: true },
        {
          ...{ fieldId: id(5), name: id(5), type: "single_select" },
          ...{ required: true, options },
        },
      ],
    });
    expect(block).not.toHaveProperty("closed");
    expect(JSON.stringify(block)).not.toMatch(/4711|preset|tableId/);
  });

  it("is closed while its table demands what it leaves out", () => {
    expect(drawn([id(4)])).toHaveProperty("closed", true);
  });
});

describe("the values", () => {
  const names = {
    options: new Map([["a", { id: "a", name: "A", color: "red" }]]),
    accounts: new Map([["p", "Person"]]),
  };

  it("read as names, and what leads nowhere is left out", () => {
    expect(toAppValue(["a", "gone"], "multi_select", names)).toEqual([
      { id: "a", name: "A", color: "red" },
    ]);
    expect(toAppValue("p", "person", names)).toEqual({
      ...{ id: "p", name: "Person" },
    });
    expect(toAppValue(["gone"], "person", names)).toBeUndefined();
    expect(toAppValue(Infinity, "number", names)).toBeUndefined();
    expect(toAppValue(false, "checkbox", names)).toBe(false);
  });
});
