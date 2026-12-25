import { describe, expect, it } from "vitest";
import { ME } from "@/app/_ui/display-options";
import type { BaseFieldType } from "@/lib/fields/value";
import { BASE_FIELD_TYPES } from "@/lib/fields/value";
import type { FormulaType } from "@/lib/formulas/types";
import type { BaseField } from "./fields";
import { planPublicBase, stillPublic } from "./public-rules";
import type { BaseViewPresentation } from "./rules";
import { baseViewOptionsSchema, type IgnoredBasePart } from "./view-options";

const field = (
  id: string,
  type: BaseFieldType = "text",
  more: Partial<BaseField> = {},
): BaseField => ({
  id,
  tableId: "t",
  name: `Feld ${id}`,
  description: "",
  type,
  format: null,
  link: null,
  lookup: null,
  formula: null,
  label: null,
  usable: null,
  required: false,
  defaultValue: null,
  conversion: null,
  version: 1,
  ...more,
});
const formula = (
  id: string,
  stored: string | null = "1",
  result: FormulaType | null = { kind: "text" },
) =>
  field(id, "formula", {
    formula: { text: stored, stored, result, kept: true },
  });
const usual = baseViewOptionsSchema.parse({});
const plan = (
  fields: BaseField[],
  uses: Record<string, string[]> = {},
  options: Partial<typeof usual> = {},
  presentation: BaseViewPresentation = "table",
  ignored: IgnoredBasePart[] = [],
) =>
  planPublicBase(
    { tableId: "t", fields },
    new Map(Object.entries(uses)),
    { ...usual, ...options },
    presentation,
    ignored,
  );
function planned(...given: Parameters<typeof plan>) {
  const found = plan(...given);
  if (typeof found === "string") throw new Error(found);
  return found;
}
const condition = (fieldId: string, value: string) => ({
  filter: {
    match: "all" as const,
    conditions: [{ fieldId, comparison: "eq" as const, values: [value] }],
  },
});

describe("what of a view may be public", () => {
  it("names every type that is, so that a new one is not", () => {
    const isPublic = (type: BaseFieldType) =>
      planned([field("n"), field("x", type)]).definition.fields.includes("x");
    expect(BASE_FIELD_TYPES.filter(isPublic)).toEqual([
      "text",
      "number",
      "date",
      "checkbox",
      "single_select",
      "multi_select",
      "long_text",
      "url",
      "email",
    ]);
    expect(isPublic("diagram" as BaseFieldType)).toBe(false);
  });

  it("leaves out every formula that reads something that is not public, over others too", () => {
    const fields = [
      field("n"),
      field("a"),
      field("p", "person"),
      field("hidden"),
      formula("good"),
      formula("overGood"),
      formula("bad"),
      formula("overBad"),
      formula("overHidden"),
      formula("unread", null),
      formula("moment", "NOW()", { kind: "date", time: true }),
      formula("many", "1", { kind: "list", of: { kind: "text" } }),
    ];
    const { definition, excluded, hiddenCount } = planned(
      fields,
      {
        good: ["a"],
        overGood: ["good", "n"],
        bad: ["p"],
        overBad: ["bad"],
        overHidden: ["hidden"],
      },
      { fields: fields.flatMap(({ id }) => (id === "hidden" ? [] : id)) },
    );
    expect(definition.fields).toEqual(["n", "a", "good", "overGood"]);
    expect(excluded).toEqual([
      { name: "Feld p", type: "person" },
      { name: "Feld bad", type: "formula", reads: "Feld p" },
      { name: "Feld overBad", type: "formula", reads: "Feld bad" },
      { name: "Feld overHidden", type: "formula", reads: "Feld hidden" },
      { name: "Feld unread", type: "formula" },
      { name: "Feld moment", type: "formula" },
      { name: "Feld many", type: "formula" },
    ]);
    expect(hiddenCount).toBe(1);
  });

  it("takes the groups only by a field that is public", () => {
    const fields = [
      field("n"),
      field("s", "single_select"),
      field("p", "person"),
    ];
    const by = (
      fieldId: string,
      presentation: BaseViewPresentation,
      shown: string[],
    ) =>
      planned(fields, {}, { group: { fieldId }, fields: shown }, presentation);
    expect(by("s", "table", ["s"]).definition.group).toEqual({ fieldId: "s" });
    const hidden = by("s", "table", []);
    expect(hidden.definition.group).toBeNull();
    expect(hidden.hiddenGroup?.name).toBe("Feld s");
    // The columns are what a board shows.
    expect(by("s", "board", []).group?.name).toBe("Feld s");
    expect(by("p", "board", ["p"]).definition.group).toBeNull();
    expect(by("p", "table", ["p"]).definition.group).toBeNull();
  });

  it("refuses what is different for everybody, unavailable or unknown", () => {
    const fields = [field("n"), field("p", "person"), formula("f", null, null)];
    expect(plan(fields, {}, condition("p", ME))).toBe("own_filter");
    // There it is a word like any other.
    expect(typeof plan(fields, {}, condition("n", ME))).toBe("object");
    expect(plan(fields, {}, condition("gone", "x"))).toBe("unavailable_filter");
    expect(plan(fields, {}, condition("f", "x"))).toBe("unavailable_filter");
    expect(
      plan(fields, {}, {}, "chart" as unknown as BaseViewPresentation),
    ).toBe("unknown_presentation");
    expect(
      planned(fields, {}, { ...condition("p", "somebody"), fields: [] }).used,
    ).toEqual([{ name: "Feld p", type: "person", for: ["filter"] }]);
  });
});

describe("a view that has lost a part", () => {
  const fields = [field("n"), field("s", "single_select")];
  it.each<[IgnoredBasePart, boolean]>([
    [{ key: "filter", fieldId: "gone" }, false],
    // One value of several: somebody who is gone, an option.
    [{ key: "filter", fieldId: "n", value: "x" }, false],
    [{ key: "sort", fieldId: "gone" }, false],
    [{ key: "group", fieldId: "gone" }, false],
    // Of a board nobody chose columns for, and what decides nothing.
    [{ key: "group", fieldId: null }, true],
    [{ key: "fields", fieldId: "gone" }, true],
    [{ key: "widths", fieldId: "gone" }, true],
  ])("without %o can be shown: %s", (part, isShown) => {
    const found = plan(fields, {}, {}, "board", [part]);
    expect(found === "unavailable_filter").toBe(!isShown);
  });
});

describe("a filter or an order by what lies elsewhere", () => {
  const link = field("l", "link", {
    link: { kind: "page", multiple: true, target: null },
  } as Partial<BaseField>);
  const lookup = field("u", "lookup", {
    lookup: {
      linkFieldId: "l",
      aggregation: "count",
      target: null,
    },
  } as Partial<BaseField>);
  const fields = [
    field("n"),
    link,
    lookup,
    formula("f"),
    formula("over"),
    formula("other"),
    formula("fine"),
    field("p", "person"),
    field("c", "created_by"),
    formula("named"),
    formula("overNamed"),
    formula("author"),
  ];
  const uses = {
    named: ["p"],
    overNamed: ["named"],
    author: ["c"],
    f: ["u"],
    over: ["f"],
    other: ["elsewhere"],
    fine: ["n"],
  };
  it("is refused, also over formulas", () => {
    for (const id of [
      "l",
      "u",
      "f",
      "over",
      "other",
      "named",
      "overNamed",
      "author",
    ]) {
      expect(plan(fields, uses, condition(id, "x")), id).toBe("linked_filter");
      expect(
        plan(fields, uses, { sort: [{ fieldId: id, descending: false }] }),
        id,
      ).toBe("linked_filter");
    }
    expect(typeof plan(fields, uses, condition("fine", "x"))).toBe("object");
  });

  it("holds back what was confirmed", () => {
    const { definition } = planned(fields, uses, condition("n", "x"));
    const changed = {
      ...definition,
      filter: condition("l", "x").filter,
      prints: {
        ...definition.prints,
        l: JSON.stringify(["link", "page", null, null]),
      },
    };
    const known = new Map(Object.entries(uses));
    expect(stillPublic(definition, fields, known)).not.toBeNull();
    expect(stillPublic(changed, fields, known)).toBeNull();
  });
});

describe("what still is", () => {
  const before = [
    field("n"),
    field("a", "number"),
    formula("f", "{a}"),
    field("h"),
  ];
  const uses = new Map([["f", ["a"]]]);
  const { definition } = planned(
    before,
    { f: ["a"] },
    { ...condition("h", "x"), fields: ["a", "f"], group: { fieldId: "a" } },
  );
  const now = (
    change: (it: BaseField) => BaseField | [],
    used: Map<string, string[]> = uses,
  ) => stillPublic(definition, before.flatMap(change), used);
  const ids = (found: ReturnType<typeof now>) =>
    found?.fields.map(({ id }) => id);
  const replace = (id: string, by: BaseField) => (it: BaseField) =>
    it.id === id ? by : it;

  it("is all of it while nothing changes but names", () => {
    expect(ids(now((it) => ({ ...it, name: "x", version: 2 })))).toEqual([
      "n",
      "a",
      "f",
    ]);
    expect(
      ids(stillPublic(definition, [...before, field("new")], uses)),
    ).toEqual(["n", "a", "f"]);
  });

  it("leaves out what is something else now, with all that reads it", () => {
    const converted = now(replace("a", field("a", "text")));
    expect(ids(converted)).toEqual(["n"]);
    expect(converted?.group).toBeNull();
    expect(ids(now(replace("f", formula("f", "{h}"))))).toEqual(["n", "a"]);
    expect(ids(now((it) => it, new Map([["f", ["h"]]])))).toEqual(["n", "a"]);
    expect(ids(now((it) => (it.id === "a" ? [] : it)))).toEqual(["n"]);
  });

  it("is nothing once a part of the filter is gone or means something else", () => {
    expect(now(replace("h", field("h", "number")))).toBeNull();
    expect(now((it) => (it.id === "h" ? [] : it))).toBeNull();
  });
});
