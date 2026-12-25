import { describe, expect, it } from "vitest";
import {
  addedBy,
  expand,
  type EntryWindow,
  type Exposure,
  type Use,
} from "./exposure";

const window = (more: Partial<EntryWindow> = {}): EntryWindow => ({
  tableId: "orders",
  own: null,
  filters: [],
  lists: true,
  ...more,
});
const use = (fieldId: string, more: Partial<Use> = {}): Use => ({
  fieldId,
  way: "value",
  through: null,
  write: false,
  window: window(),
  ...more,
});
const exposure = (uses: Use[], ...windows: EntryWindow[]): Exposure => ({
  uses,
  windows: windows.map((one) => ({ ...one, pageId: "page", blockId: null })),
});
const added = (before: EntryWindow[], next: EntryWindow) =>
  addedBy(exposure([], next), exposure([], ...before)).windows.map(
    ({ reason }) => reason,
  );

describe("what a publication adds", () => {
  it("tells where more entries are read", () => {
    const filtered = window({ filters: ["a"] });
    const own = window({ own: "who" });
    expect(added([], window())).toEqual(["table"]);
    expect(added([window({ tableId: "other" })], window())).toEqual(["table"]);
    expect(added([window()], filtered)).toEqual([]);
    expect(added([window()], own)).toEqual([]);
    expect(added([filtered], window({ filters: ["a", "b"] }))).toEqual([]);
    expect(added([filtered], window())).toEqual(["filter"]);
    expect(added([filtered], window({ filters: ["b"] }))).toEqual(["filter"]);
    expect(added([own], window())).toEqual(["own"]);
    expect(added([own], window({ own: "contact" }))).toEqual(["own"]);
    expect(added([window({ lists: false })], window())).toEqual(["list"]);
    expect(added([window()], window({ lists: false }))).toEqual([]);
  });

  it("tells a field again for more entries, another way or to change it", () => {
    const narrow = window({ filters: ["a"] });
    const before = exposure([use("amount", { window: narrow })]);
    const isNew = (next: Use) => addedBy(exposure([next]), before).uses.length;
    expect(isNew(use("amount", { window: narrow }))).toBe(0);
    expect(isNew(use("amount"))).toBe(1);
    expect(isNew(use("amount", { window: narrow, write: true }))).toBe(1);
    expect(isNew(use("amount", { window: narrow, way: "name" }))).toBe(0);
    expect(isNew(use("amount", { window: narrow, way: "form" }))).toBe(1);
    expect(
      isNew(
        use("amount", {
          window: narrow,
          through: { kind: "lookup", fieldId: "from" },
        }),
      ),
    ).toBe(1);
  });

  it("follows what values come from, also in a circle", () => {
    const origins = new Map([
      ["total", { formulaUses: ["price", "from"] }],
      ["from", { lookupOf: "contact" }],
      [
        "customer",
        { link: { tableId: "c", sameBase: true, firstFieldId: "new" } },
      ],
      [
        "shop",
        { link: { tableId: "s", sameBase: false, firstFieldId: "title" } },
      ],
      ["price", { formulaUses: ["total"] }],
      ["contact", {}],
    ]);
    const { uses } = expand(
      exposure([use("total"), use("customer"), use("shop")]),
      origins,
      { c: "name" },
    );
    expect(
      uses.map(({ fieldId, through }) => [fieldId, through?.kind ?? null]),
    ).toEqual([
      ["total", null],
      ["price", "formula"],
      ["total", "formula"],
      ["from", "formula"],
      ["contact", "lookup"],
      ["customer", null],
      ["name", "link"],
      ["shop", null],
      ["title", "link"],
    ]);
  });
});
