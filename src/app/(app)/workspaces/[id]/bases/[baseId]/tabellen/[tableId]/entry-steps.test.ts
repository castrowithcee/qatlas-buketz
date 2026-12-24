import { describe, expect, it } from "vitest";
import { neighbourOf, type EntryStand } from "./entry-steps";

const sections = [
  { key: "a", count: 2 },
  { key: "empty", count: 0 },
  { key: "b", count: 1 },
];
const from = (
  key: string,
  index: number,
  offset: number,
  by: 1 | -1,
  hasLeft = false,
) => {
  const stand: EntryStand = { key, index, offset };
  const next = neighbourOf(sections, stand, by, hasLeft);
  return next && `${next.section.key}${next.offset} ${next.index}`;
};

describe("the entry beside another one", () => {
  it("is the next of its group, or the first or last of the one beside it", () => {
    expect(from("a", 0, 0, 1)).toBe("a1 0");
    expect(from("a", 0, 1, 1)).toBe("b0 2");
    expect(from("b", 2, 0, 1)).toBeNull();
    expect(from("b", 2, 0, -1)).toBe("a1 0");
    expect(from("a", 0, 0, -1)).toBeNull();
  });

  it("goes on from the place that an entry has left", () => {
    expect(from("a", 0, 1, 1, true)).toBe("a1 0");
    expect(from("a", 0, 1, -1, true)).toBe("a0 0");
    // It was the last one.
    expect(from("a", 0, 2, 1, true)).toBe("b0 2");
    expect(from("a", 0, 5, -1, true)).toBe("a1 0");
  });

  it("goes on where a whole group has gone", () => {
    expect(from("gone", 2, 0, 1, true)).toBe("b0 2");
    expect(from("gone", 2, 0, -1, true)).toBe("a1 0");
    expect(from("gone", 3, 0, 1, true)).toBeNull();
    expect(from("gone", 3, 0, -1, true)).toBe("b0 2");
    expect(from("gone", 0, 0, -1, true)).toBeNull();
    expect(
      neighbourOf([], { key: "", index: 0, offset: 0 }, 1, true),
    ).toBeNull();
  });
});
