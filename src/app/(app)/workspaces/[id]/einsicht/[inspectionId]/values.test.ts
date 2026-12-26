import { expect, it } from "vitest";
import type { BaseEntry, BaseField } from "@/lib/bases";
import { inspectedFields } from "./parts";
import { inspectedValue } from "./values";

const field = (id: string, more: Partial<BaseField>) =>
  ({
    ...{ id, name: id, format: null, link: null, lookup: null, formula: null },
    ...more,
  }) as BaseField;
const target = { baseId: "b", tableId: "other" };
const [name, kind, note, taste, price, secret, total] = inspectedFields({
  fields: [
    field("name", { type: "text" }),
    field("kind", { type: "single_select" }),
    field("note", { type: "link" }),
    field("taste", {
      type: "lookup",
      lookup: {
        linkFieldId: "note",
        aggregation: "list",
        target: { ...target, fieldId: "far", type: "multi_select" },
      },
    }),
    field("price", {
      type: "number",
      format: { kind: "currency", currency: "EUR" },
    }),
    field("secret", {
      type: "lookup",
      lookup: { linkFieldId: "note", aggregation: null, target: null },
    }),
    field("total", {
      type: "formula",
      formula: { text: "", stored: "", result: { kind: "text" }, kept: true },
    }),
  ],
  options: {
    kind: [{ id: "k", name: "Roman" }],
    far: [{ id: "x", name: "Herb" }],
  } as never,
});
const entry: BaseEntry = {
  ...{ id: "e", tableId: "t", name: "Oboe", version: 1 },
  values: { name: "Oboe", kind: "k", note: ["1", "2"], taste: ["x"], price: 5 },
  links: { note: { targets: [{ id: "1", name: null }], hidden: 1 } },
  formulas: { total: { status: "error", message: "Durch null" } as never },
};
const read = (one: typeof name) => inspectedValue(one!, entry, {});

it("reads the values of an inspected entry in words", () => {
  expect(read(name).texts).toEqual(["Oboe"]);
  expect(read(kind)).toMatchObject({ texts: ["Roman"], isList: true });
  expect(read(price).texts).toEqual(["5,00\u00a0€"]);
  // The options are those of another table of the same base.
  expect(read(taste).texts).toEqual(["Herb"]);
  expect(read(total)).toMatchObject({ texts: ["Fehler: Durch null"] });
});

it("tells of what is hidden without its name", () => {
  expect(read(note)).toMatchObject({
    texts: ["Ohne Namen"],
    more: 1,
    hidden: 1,
  });
  expect(read(secret)).toMatchObject({ texts: [], hidden: 1 });
});
