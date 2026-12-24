import { describe, expect, it } from "vitest";
import { inReadingOrder, publicThrough } from "./public-tree";

describe("the order of public pages", () => {
  it("puts every page before those below it, each level as it was given", () => {
    const page = (id: string, parentId: string | null) => ({ id, parentId });
    const ordered = inReadingOrder([
      page("b1", "b"),
      page("a", null),
      page("a1", "a"),
      page("b", null),
      page("a2", "a"),
      page("a1x", "a1"),
    ]);
    expect(ordered.map(({ id, depth }) => `${depth} ${id}`)).toEqual([
      "0 a",
      "1 a1",
      "2 a1x",
      "1 a2",
      "0 b",
      "1 b1",
    ]);
    expect(inReadingOrder([])).toEqual([]);
  });

  it("holds however deep the pages are nested", () => {
    const deep = Array.from({ length: 50_000 }, (_, at) => ({
      id: String(at),
      parentId: at === 0 ? null : String(at - 1),
    }));
    const ordered = inReadingOrder(deep.toReversed());
    expect(ordered).toHaveLength(deep.length);
    expect(ordered.every(({ id, depth }) => id === String(depth))).toBe(true);
  });
});

describe("why a page is public", () => {
  const marks = { teamspaces: ["wiki"], pages: ["top", "middle"] };
  const page = (id: string, ancestorIds: string[], placeId = "other") =>
    publicThrough(marks, { id, ancestorIds, placeId });

  it("names the page itself, else the nearest one above, else the teamspace", () => {
    expect(page("middle", ["top"], "wiki")).toEqual({
      kind: "page",
      pageId: "middle",
    });
    expect(page("leaf", ["top", "middle", "low"], "wiki")).toEqual({
      kind: "above",
      pageId: "middle",
    });
    expect(page("beside", ["low"], "wiki")).toEqual({ kind: "teamspace" });
    expect(page("beside", ["low"])).toBeNull();
  });
});
