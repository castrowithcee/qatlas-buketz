import { describe, expect, it } from "vitest";
import { fittingCount, isShownAt } from "./use-fitting-count";

const shown = (count: number, current: number) =>
  [0, 1, 2, 3, 4].filter((at) => isShownAt(at, count, current));

describe("isShownAt", () => {
  it("shows the first ones, and the current one in place of the last of them", () => {
    expect(shown(5, 4)).toEqual([0, 1, 2, 3, 4]);
    expect(shown(3, 1)).toEqual([0, 1, 2]);
    expect(shown(3, 4)).toEqual([0, 1, 4]);
    expect(shown(3, -1)).toEqual([0, 1, 2]);
    expect(shown(1, 4)).toEqual([4]);
    expect(shown(0, 4)).toEqual([4]);
  });
});

describe("fittingCount", () => {
  const widths = [100, 80, 60, 70, 90];
  const fits = (room: number, current = -1) =>
    fittingCount(widths, 50, 2, room, current);

  it("needs the button for the rest only when one has no room", () => {
    expect(fits(408)).toBe(5);
    expect(fits(407)).toBe(4);
    expect(fits(365)).toBe(3);
  });

  it("counts the width of the current one", () => {
    // 100 + 80 + 90 and the button.
    expect(fits(326, 4)).toBe(3);
    expect(fits(325, 4)).toBe(2);
    expect(fits(10, 4)).toBe(0);
  });
});
