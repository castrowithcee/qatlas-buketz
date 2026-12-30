import { describe, expect, it } from "vitest";
import type { ComparedAs } from "@/lib/bases/entry";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import type { BaseFieldType } from "@/lib/fields/value";
import {
  asText,
  dependsOn,
  isFixedBaseRule,
  viewWithoutFixed,
  withIds,
  withReaders,
} from "./base-structure";
import type { PartBaseField } from "./parts";

const id = (n: number) =>
  `2f0c9a52-6f0e-4f0a-8f5b-${String(n).padStart(12, "0")}`;
const field = (
  n: number,
  type: BaseFieldType,
  more: Partial<PartBaseField> = {},
): PartBaseField => ({
  ...{ id: id(n), name: `F${n}`, description: "", type },
  ...{ required: false, defaultValue: null, ...more },
});
const options = (given: object): BaseViewOptions =>
  baseViewOptionsSchema.parse(given);

describe("withIds", () => {
  it("renames ids in values, keys and formulas and leaves others", () => {
    const ids = new Map([[id(1), id(11)]]);
    expect(
      withIds(
        {
          widths: { [id(1)]: 100, [id(2)]: 50 },
          formula: `{#${id(1).toUpperCase()}} & {#${id(2)}}`,
          text: "1 & 2",
        },
        ids,
      ),
    ).toEqual({
      widths: { [id(11)]: 100, [id(2)]: 50 },
      formula: `{#${id(11)}} & {#${id(2)}}`,
      text: "1 & 2",
    });
  });
});

describe("withReaders", () => {
  it("finds what reads a field over several steps and tables, and nothing else", () => {
    const tables = [
      {
        fields: [
          field(1, "text"),
          field(2, "link", {
            link: {
              ...{ kind: "entry", multiple: true },
              ...{ tableId: id(90), otherId: null },
            },
          }),
          field(3, "lookup", {
            lookup: { linkId: id(2), aggregation: "sum", fieldId: id(91) },
          }),
          field(5, "formula", { formula: `{#${id(4)}} + 1` }),
          field(4, "formula", { formula: `{#${id(3)}} * 2` }),
          field(6, "formula", { formula: `LEN({#${id(1)}})` }),
        ],
      },
      { fields: [field(7, "formula", { formula: `{#${id(8)}}.{#${id(4)}}` })] },
    ];
    expect(withReaders(tables, [id(2)])).toEqual(
      new Set([2, 3, 4, 5, 7].map(id)),
    );
    expect(withReaders(tables, [])).toEqual(new Set());
  });
});

describe("asText", () => {
  it("keeps the name and nothing that belongs to the type", () => {
    expect(
      asText(
        field(1, "number", {
          ...{ required: true, defaultValue: 5, format: { kind: "percent" } },
        }),
      ),
    ).toEqual(field(1, "text"));
  });
});

const compared = (type: BaseFieldType, list = false): ComparedAs => ({
  ...{ type, list, fieldId: id(1) },
});
const FIELDS = new Map<string, ComparedAs | null>([
  [id(1), compared("person")],
  [id(2), compared("date")],
  [id(3), compared("link")],
  [id(4), compared("link")],
  [id(5), compared("text")],
  [id(6), compared("created_at")],
]);
const INSIDE = new Set([id(3)]);
const TAKEN = new Set([id(51)]);
const filtered = (fieldId: string, values: unknown[]) =>
  viewWithoutFixed(
    options({
      filter: { conditions: [{ fieldId, comparison: "eq", values }] },
    }),
    FIELDS,
    INSIDE,
    TAKEN,
  )?.filter.conditions;

describe("viewWithoutFixed", () => {
  it("takes people, days and entries of the base out of a filter", () => {
    expect(filtered(id(1), ["ich", null, id(50)])).toMatchObject([
      { values: ["ich", null] },
    ]);
    expect(filtered(id(2), [null, "2031-07-19"])).toMatchObject([
      { values: [null] },
    ]);
    expect(filtered(id(3), [null, id(50)])).toMatchObject([{ values: [null] }]);
    expect(filtered(id(3), [id(50), id(51)])).toMatchObject([
      { values: [id(51)] },
    ]);
    expect(filtered(id(4), [id(50)])).toMatchObject([{ values: [id(50)] }]);
    expect(filtered(id(5), ["2031-07-19"])).toMatchObject([
      { values: ["2031-07-19"] },
    ]);
  });

  it("gives up a view that would leave out less", () => {
    const but = (...values: unknown[]) =>
      viewWithoutFixed(
        options({
          filter: {
            conditions: [{ fieldId: id(1), comparison: "ne", values }],
          },
        }),
        ...([FIELDS, INSIDE, TAKEN] as const),
      );
    expect(but("ich", id(50))).toBeNull();
    expect(but("ich", null)).not.toBeNull();
  });

  it("gives up a view that would show more, also because of a group", () => {
    expect(filtered(id(1), [id(50)])).toBeUndefined();
    expect(filtered(id(6), ["2031-07-19"])).toBeUndefined();
    const grouped = options({
      filter: {
        conditions: [
          {
            match: "any",
            conditions: [
              { fieldId: id(5), comparison: "eq", values: ["x"] },
              { fieldId: id(3), comparison: "eq", values: [id(50)] },
            ],
          },
        ],
      },
    });
    expect(viewWithoutFixed(grouped, FIELDS, INSIDE, TAKEN)).toBeNull();
    expect(viewWithoutFixed(grouped, FIELDS, new Set(), TAKEN)).toEqual(
      grouped,
    );
  });
});

describe("dependsOn", () => {
  it("counts what decides on the entries, not columns", () => {
    const gone = new Set([id(1)]);
    const by = { fieldId: id(1) };
    expect(dependsOn(options({ group: by }), gone)).toBe(true);
    expect(
      dependsOn(options({ sort: [{ ...by, descending: true }] }), gone),
    ).toBe(true);
    const value = { summary: "sum", ...by };
    expect(dependsOn(options({ chart: { kind: "ring", value } }), gone)).toBe(
      true,
    );
    expect(
      dependsOn(options({ fields: [id(1)], widths: { [id(1)]: 100 } }), gone),
    ).toBe(false);
  });
});

describe("isFixedBaseRule", () => {
  const created = { type: "entry.created" as const, tableId: id(9) };
  const isFixed = (action: object, trigger: object = created) =>
    isFixedBaseRule({ trigger: trigger as typeof created, action }, FIELDS);

  it("tells what names a person, a day, a hidden project or a webhook", () => {
    const set = (n: number, value: unknown) => ({
      ...{ type: "set_field", fieldId: id(n), value },
    });
    expect(isFixed(set(1, id(50)))).toBe(true);
    expect(isFixed(set(2, "2031-07-19"))).toBe(true);
    expect(isFixed(set(2, null))).toBe(false);
    expect(isFixed(set(5, "x"))).toBe(false);
    expect(isFixed({ type: "notify", accountId: id(50) })).toBe(true);
    expect(isFixed({ type: "notify", fieldId: id(1) })).toBe(false);
    expect(isFixed({ type: "call_webhook", webhookId: null })).toBe(true);
    const task = { type: "create_task", title: "x" };
    expect(isFixed({ ...task, projectId: null })).toBe(true);
    expect(isFixed({ ...task, projectId: id(50) })).toBe(false);
    const changed = {
      ...{ type: "entry.field_changed", tableId: id(9), fieldId: id(2) },
    };
    expect(isFixed(set(5, "x"), { ...changed, value: "2031-07-19" })).toBe(
      true,
    );
    expect(isFixed(set(5, "x"), changed)).toBe(false);
  });
});
