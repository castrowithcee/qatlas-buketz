import { describe, expect, it } from "vitest";
import { cardGrid } from "./card-grid";
import { linesOf, type Section } from "./lines";

const group = (value: string, count: number): Section => ({
  key: value,
  count,
  group: { value },
});
const HEIGHTS = { heading: 40, card: 200 };
const keysFrom = (grid: ReturnType<typeof cardGrid>) => (line: number) =>
  Object.fromEntries(
    ["Left", "Right", "Up", "Down"].map((way) => [
      way,
      grid.step(line, `Arrow${way}`, 1),
    ]),
  );

describe("5,000 cards", () => {
  const grid = cardGrid(linesOf([{ key: "", count: 5_000 }]), 6);

  it("stand in rows of the same height, down to the last one", () => {
    expect(grid.total).toEqual({ headings: 0, cards: 834 });
    expect(grid.rowOf(20)).toEqual({ from: 18, to: 24 });
    expect(grid.rowOf(4_999)).toEqual({ from: 4_998, to: 5_000 });
    expect(grid.lineAt(-50, HEIGHTS)).toBe(0);
    expect(grid.lineAt(200 * 500 + 1, HEIGHTS)).toBe(3_000);
    expect(grid.lineAt(10 ** 9, HEIGHTS)).toBe(4_998);
  });

  it("leave the room of those that are not there", () => {
    const rooms = [
      grid.between(-1, 3_000),
      grid.between(3_005, 3_012),
      grid.between(3_017, 5_000),
    ].map(({ cards }) => cards);
    expect(rooms).toEqual([500, 1, 331]);
    expect(grid.between(3_000, 3_001).cards).toBe(0);
    // With the two rows between them all are there.
    expect(rooms.reduce((sum, one) => sum + one, 2)).toBe(grid.total.cards);
  });

  it("are gone through in both directions", () => {
    const from = keysFrom(grid);
    expect(from(20)).toEqual({ Left: 19, Right: 21, Up: 14, Down: 26 });
    expect(from(0)).toEqual({ Left: 0, Right: 1, Up: 0, Down: 6 });
    // The last row is shorter.
    expect(from(4_997).Down).toBe(4_999);
    expect(from(4_999)).toMatchObject({ Right: 4_999, Down: 4_999 });
    expect(grid.step(20, "Home", 1)).toBe(18);
    expect(grid.step(20, "End", 1)).toBe(23);
    expect(grid.step(20, "PageDown", 3)).toBe(38);
    expect(grid.step(20, "PageUp", 9)).toBe(2);
  });
});

describe("cards in groups", () => {
  // Lines: A 0, its cards 1 to 5, closed B 6, C without entries 7, D 8, its card 9.
  const lines = linesOf(
    [group("A", 5), group("B", 7), group("C", 0), group("D", 1)],
    (key) => key === "B",
  );
  const grid = cardGrid(lines, 3);

  it("begin a new row below each heading", () => {
    expect(grid.total).toEqual({ headings: 4, cards: 3 });
    expect(grid.rowOf(0)).toEqual({ from: 0, to: 1 });
    expect(grid.rowOf(5)).toEqual({ from: 4, to: 6 });
    const tops = [0, 39, 40, 239, 240, 440, 480, 520, 560, 900];
    expect(tops.map((y) => grid.lineAt(y, HEIGHTS))).toEqual([
      0, 0, 1, 1, 4, 6, 7, 8, 9, 9,
    ]);
    expect(grid.between(2, 9)).toEqual({ headings: 3, cards: 1 });
    expect(grid.between(-1, 10)).toEqual(grid.total);
  });

  it("are left for the headings by key", () => {
    const from = keysFrom(grid);
    expect(from(2)).toEqual({ Left: 1, Right: 3, Up: 0, Down: 5 });
    expect(from(3).Down).toBe(5);
    expect(from(5)).toEqual({ Left: 4, Right: 6, Up: 2, Down: 6 });
    expect(from(6)).toEqual({ Left: 5, Right: 7, Up: 4, Down: 7 });
    expect(from(9)).toMatchObject({ Up: 8, Down: 9 });
  });
});
