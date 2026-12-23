import { describe, expect, it } from "vitest";
import { BASE_FIELD_TYPES, type BaseFieldType } from "@/lib/fields/value";
import type { EntryField } from "./entry";
import { checkConditions, type BaseCondition } from "./entry-filter";
import { BASE_COMPARISONS } from "./rules";

const id = (n: number) =>
  `a0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const fieldId = (type: BaseFieldType) => id(BASE_FIELD_TYPES.indexOf(type));
/** The lookup reads a hidden field, the others below what their names tell. */
const lookups = {
  count: { aggregation: "count", fieldId: null, type: null },
  sum: { aggregation: "sum", fieldId: id(1), type: "number" },
  latest: { aggregation: "max", fieldId: id(1), type: "date" },
  texts: { aggregation: "list", fieldId: id(1), type: "text" },
  options: { aggregation: "list", fieldId: id(301), type: "multi_select" },
} as const;
const lookupId = (name: keyof typeof lookups) =>
  id(310 + Object.keys(lookups).indexOf(name));
const fields: EntryField[] = [
  ...BASE_FIELD_TYPES.map((type) => ({ id: fieldId(type), type })),
  ...Object.entries(lookups).map(([name, lookup]) => ({
    id: lookupId(name as keyof typeof lookups),
    type: "lookup" as const,
    lookup,
  })),
];
const option = id(100);
const account = id(200);
const linkedOption = id(101);
const optionIds = new Map([
  [fieldId("single_select"), new Set([option])],
  [fieldId("multi_select"), new Set([option])],
  [lookups.options.fieldId, new Set([linkedOption])],
]);
const check = (
  field: BaseFieldType | keyof typeof lookups,
  comparison: BaseCondition["comparison"],
  ...values: unknown[]
) =>
  checkConditions(
    [
      {
        fieldId:
          field in lookups
            ? lookupId(field as keyof typeof lookups)
            : fieldId(field as BaseFieldType),
        comparison,
        values,
      },
    ],
    fields,
    optionIds,
  );
/** The checked values, or the message of the refusal. */
const result = (...args: Parameters<typeof check>) => {
  const checked = check(...args);
  return checked.status === "ok"
    ? checked.conditions[0]!.values
    : checked.message;
};

describe("checkConditions", () => {
  it("allows for each type what it can be compared by", () => {
    const sample: Record<BaseFieldType, unknown> = {
      text: "a",
      long_text: "a",
      url: "https://example.com/",
      email: "a@example.com",
      number: 1,
      date: "2027-02-28",
      checkbox: false,
      single_select: option,
      multi_select: option,
      person: account,
      created_at: "2027-02-28",
      updated_at: "2027-02-28",
      created_by: account,
      updated_by: account,
      link: account,
      lookup: "anything",
    };
    const allowed = (type: BaseFieldType) =>
      BASE_COMPARISONS.filter(
        (comparison) => check(type, comparison, sample[type]).status === "ok",
      );
    for (const type of BASE_FIELD_TYPES) {
      expect(allowed(type), type).toEqual(
        ["text", "long_text", "url", "email"].includes(type)
          ? ["eq", "ne", "contains"]
          : ["number", "date", "created_at", "updated_at"].includes(type)
            ? ["eq", "ne", "lt", "lte", "gt", "gte"]
            : type === "lookup"
              ? BASE_COMPARISONS
              : ["eq", "ne"],
      );
    }
  });

  it("keeps empty, 0 and false apart and takes empty for eq and ne alone", () => {
    expect(result("number", "eq", null, 0)).toEqual([null, 0]);
    expect(result("checkbox", "ne", null, false)).toEqual([null, false]);
    expect(result("created_at", "eq", null)).toEqual([null]);
    expect(result("number", "lt", null)).toContain("not empty");
    expect(result("text", "contains", " ")).toContain("not empty");
    expect(result("created_at", "gte", null)).toContain("not empty");
  });

  it("compares a link by id, whether there is something with it or not", () => {
    expect(result("link", "eq", id(999).toUpperCase(), null)).toEqual([
      id(999),
      null,
    ]);
    expect(result("link", "ne", "A")).toContain("Expected the id");
    expect(result("link", "eq", [account])).toContain("Expected the id");
  });

  it("compares a lookup by the type of its value", () => {
    expect(result("count", "gte", 1)).toEqual([1]);
    expect(result("sum", "eq", null, 0.5)).toEqual([null, 0.5]);
    expect(result("sum", "eq", "1")).toContain("Expected a number");
    expect(result("sum", "contains", "1")).toContain("no 'contains'");
    expect(result("latest", "lt", "2027-02-28")).toEqual(["2027-02-28"]);
  });

  it("finds one value of a list, and nothing else about it", () => {
    expect(result("texts", "eq", "a", null)).toEqual(["a", null]);
    expect(result("texts", "contains", "a")).toContain("no 'contains'");
    expect(result("options", "ne", linkedOption)).toEqual([linkedOption]);
    expect(result("options", "eq", option)).toContain("Expected the id");
  });

  it("does not tell of what type a hidden value is", () => {
    for (const value of ["a", 1, true, "2027-02-28", ["\0"]]) {
      expect(result("lookup", "eq", value)).toEqual([false]);
      expect(result("lookup", "gt", value)).toEqual([false]);
      expect(result("lookup", "contains", value)).toEqual([false]);
    }
    expect(result("lookup", "ne", null)).toEqual([null]);
    expect(result("lookup", "gt", null)).toContain("not empty");
  });

  it("refuses values of another type and naming the field", () => {
    for (const [type, value] of [
      ["number", "1"],
      ["date", "28.02.2027"],
      ["date", "2027-02-30"],
      ["checkbox", "false"],
      ["single_select", account],
      ["multi_select", [option]],
      ["person", "me"],
      ["created_by", 1],
      ["text", 1],
      ["email", "a"],
      ["updated_at", "2027-02-28T10:00:00"],
      ["updated_at", "2027-02-30T10:00:00Z"],
      ["updated_at", "0000-02-01"],
    ] as const) {
      expect(check(type, "eq", value), `${type} ${value}`).toMatchObject({
        status: "invalid",
        field: "filter",
        message: expect.stringContaining(`'${fieldId(type)}': Expected`),
      });
    }
  });

  it("reads times with their offset and as exact as they are told", () => {
    expect(
      result(
        "created_at",
        "eq",
        "2027-02-28",
        "2027-02-28T10:00:00.123456+02:00",
        "2027-02-28T10:00Z",
      ),
    ).toEqual([
      "2027-02-28",
      "2027-02-28T08:00:00.123Z",
      "2027-02-28T10:00:00.000Z",
    ]);
  });

  it("takes several values only where any of them may match", () => {
    expect(result("number", "gte", 1, 2)).toContain("takes one value");
    expect(result("number", "gte")).toContain("takes one value");
    expect(result("text", "contains", "a", "b")).toEqual(["a", "b"]);
    expect(result("text", "eq")).toContain("1 to 50");
    expect(result("text", "eq", ...Array(51).fill("a"))).toContain("1 to 50");
  });

  it("finds a field by its id in any case and refuses others", () => {
    const condition = { comparison: "eq", values: [1] } as const;
    const one = (fieldId: string) =>
      checkConditions(
        [{ ...condition, values: [1], fieldId }],
        fields,
        optionIds,
      );
    expect(one(fieldId("number").toUpperCase())).toMatchObject({
      conditions: [{ field: fieldId("number"), op: "eq", values: [1] }],
    });
    expect(one(id(999))).toEqual({
      status: "invalid",
      field: "filter",
      message: `'${id(999)}': Not a field of this table.`,
    });
    expect(
      checkConditions(
        Array(51).fill({ ...condition, fieldId: fieldId("number") }),
        fields,
        optionIds,
      ),
    ).toMatchObject({ status: "invalid", message: "At most 50 conditions." });
  });
});
