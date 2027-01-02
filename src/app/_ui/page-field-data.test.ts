import { describe, expect, it } from "vitest";
import type { PageField } from "@/lib/fields";
import {
  fieldChanges,
  fieldsOfRestoration,
  fieldTextsOf,
} from "./page-field-data";

const field = (id: string, more: Partial<PageField>): PageField => ({
  ...{ id, name: id.toUpperCase(), description: "", type: "text" },
  ...{ archived: false, selectable: true, own: false, options: null },
  ...more,
});
const option = (id: string, active = true) => ({
  ...{
    id,
    name: `Option ${id}`,
    active,
    color: "red" as const,
    icon: null,
    version: 1,
  },
});
const known = {
  fields: [
    field("etat", { type: "number", selectable: false }),
    field("rest", {}),
    field("tags", {
      type: "multi_select",
      options: [option("a"), option("b"), option("c", false)],
    }),
    field("who", { type: "person" }),
  ],
  people: [{ id: "u", name: "Mira" }],
};

describe("the values of versions", () => {
  it("compares by names and keeps back what the reader does not see", () => {
    expect(
      fieldChanges(
        known,
        { tags: ["b", "a"], etat: 1.5, secret: "x" },
        { tags: ["a", "b"], who: "u" },
      ),
    ).toEqual({
      shown: [
        { name: "ETAT", before: "1,5", after: null },
        { name: "WHO", before: null, after: "Mira" },
      ],
      hidden: true,
    });
  });

  it("lists them by the names of options and people", () => {
    expect(
      fieldTextsOf(known, { tags: ["a", "c"], who: "u", secret: "x" }),
    ).toEqual(["TAGS: Option a, Option c", "WHO: Mira"]);
  });

  it("tells which come back with a version, and that others do not", () => {
    expect(
      fieldsOfRestoration(known, { rest: "now" }, { tags: ["a", "c"] }),
    ).toEqual({ names: ["REST", "TAGS"], isLess: true });
    // Neither a field of another project nor an option that is not in use.
    expect(fieldsOfRestoration(known, {}, { etat: 1, tags: ["c"] })).toEqual({
      names: [],
      isLess: true,
    });
    // What the page still has can stay.
    expect(
      fieldsOfRestoration(known, { tags: ["c"] }, { tags: ["b", "c"] }),
    ).toEqual({ names: ["TAGS"], isLess: false });
  });
});
