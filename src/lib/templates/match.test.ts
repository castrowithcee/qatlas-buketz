import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/catalogs", () => ({}));
vi.mock("@/lib/fields", () => ({}));
const { entriesWithIds, fieldsWithIds, findEntry } = await import("./match");

describe("an entry of a template", () => {
  const choices = [
    { id: "1", name: "Bereit" },
    { id: "2", name: "in Arbeit " },
    { id: "3", name: "Bereit" },
  ];

  it("is itself while it can be chosen, or else one of its name", () => {
    expect(findEntry({ id: "3", name: "Umbenannt" }, choices)).toBe("3");
    expect(findEntry({ id: "9", name: "In Arbeit" }, choices)).toBe("2");
    expect(findEntry({ id: "9", name: "Bereit" }, choices)).toBe("1");
    expect(findEntry({ id: "9", name: "Fertig" }, choices)).toBeNull();
  });
});

describe("the values of a template", () => {
  const ids = new Map([
    ["field", "new"],
    ["twin", "new"],
    ["option", "o"],
  ]);

  it("keep what can still be chosen", () => {
    const type = "multi_select" as const;
    expect(
      fieldsWithIds([{ id: "field", type, value: ["option", "gone"] }], ids),
    ).toEqual([{ id: "new", type, value: ["o"] }]);
    expect(
      fieldsWithIds([{ id: "field", type, value: ["gone"] }], ids),
    ).toEqual([]);
    expect(
      fieldsWithIds(
        [{ id: "field", type: "single_select", value: "gone" }],
        ids,
      ),
    ).toEqual([]);
  });

  it("have one per field and none of a field that is gone", () => {
    const text = { type: "text" as const, value: "a" };
    expect(
      fieldsWithIds(
        [
          { id: "field", ...text },
          { id: "twin", ...text, value: "b" },
          { id: "gone", ...text },
        ],
        ids,
      ),
    ).toEqual([{ id: "new", ...text }]);
    expect(entriesWithIds(["field", "twin", "gone"], ids)).toEqual(["new"]);
  });
});
