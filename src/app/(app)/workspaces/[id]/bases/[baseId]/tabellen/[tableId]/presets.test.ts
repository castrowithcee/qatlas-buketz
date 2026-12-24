import { describe, expect, it } from "vitest";
import {
  baseViewOptionsSchema,
  type BaseViewOptions,
} from "@/lib/bases/view-options";
import { presetsOf } from "./presets";
import { fieldOf } from "./test-table";

const fields = [
  fieldOf("text", { id: "name" }),
  fieldOf("number"),
  fieldOf("date"),
  fieldOf("checkbox"),
  fieldOf("single_select"),
  fieldOf("multi_select"),
  fieldOf("person"),
  fieldOf("created_by"),
  fieldOf("link"),
];
const people = [
  { id: "me", name: "Anna", member: true },
  { id: "former", name: "Früher", member: false },
];
const NONE = baseViewOptionsSchema.parse({});
const when = (fieldId: string, comparison: string, ...values: unknown[]) =>
  ({ fieldId, comparison, values }) as never;
const by = (
  filter: Partial<BaseViewOptions["filter"]>,
  group: BaseViewOptions["group"] = null,
  value?: string | number | boolean | null,
) =>
  presetsOf(
    { filter: { ...NONE.filter, ...filter }, group },
    fields,
    people,
    "me",
    value,
  );

describe("what a new entry gets from the view", () => {
  it("is what the filter leaves no choice about", () => {
    expect(
      by({
        conditions: [
          when("single_select", "eq", "a"),
          when("number", "eq", 0),
          when("checkbox", "eq", false),
          when("person", "eq", "ich"),
          when("date", "gte", "2027-01-01"),
          when("name", "contains", "x"),
          { match: "any", conditions: [when("multi_select", "eq", "b")] },
        ],
      }),
    ).toEqual({
      single_select: ["a"],
      number: ["0"],
      checkbox: ["false"],
      person: ["me"],
      multi_select: ["b"],
    });
    const open = [when("single_select", "eq", "a"), when("number", "eq", 1)];
    expect(by({ match: "any", conditions: open })).toEqual({});
    expect(by({ conditions: [{ match: "any", conditions: open }] })).toEqual(
      {},
    );
  });

  it("is nothing that nobody can enter", () => {
    expect(
      by({
        conditions: [
          when("single_select", "eq", "old"),
          when("multi_select", "eq", "a", "b"),
          when("person", "eq", "former"),
          when("created_by", "eq", "ich"),
          when("link", "eq", "x"),
        ],
      }),
    ).toEqual({});
  });

  it("is the value of its group before that of the filter", () => {
    const filter = { conditions: [when("single_select", "eq", "a")] };
    const group = (fieldId: string) => ({ fieldId });
    expect(by(filter, group("single_select"), "b")).toEqual({
      single_select: ["b"],
    });
    expect(by({}, group("date"), "2027-03-04")).toEqual({
      date: ["2027-03-04"],
    });
    // Empty on purpose, whatever the default is.
    expect(by({}, group("number"), null)).toEqual({ number: [] });
    for (const [of, value] of [
      ["single_select", "old"],
      ["created_by", "me"],
      ["link", "x"],
    ] as const) {
      expect(by({}, group(of), value), of).toBeNull();
    }
    expect(
      by({}, { fieldId: "date", interval: "month" }, "2027-03"),
    ).toBeNull();
  });
});
