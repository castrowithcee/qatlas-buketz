import { describe, expect, it } from "vitest";
import { axisOf, isStacked, marksOf, markOf, placeOn } from "./drawing";
import { drawingOf, partOf, seriesOf } from "./test-drawing";

describe("the axis", () => {
  it("has round steps around all amounts and 0", () => {
    expect(axisOf([176, 9])).toEqual([0, 50, 100, 150, 200]);
    expect(axisOf([3091, 420])).toEqual([0, 1000, 2000, 3000, 4000]);
    expect(axisOf([-4.5, 10])).toEqual([-5, 0, 5, 10]);
    expect(axisOf([-30, -2])).toEqual([-30, -20, -10, 0]);
    expect(axisOf([0.3])).toEqual([0, 0.1, 0.2, 0.3]);
    expect(axisOf([0])).toEqual([0, 1]);
    expect(axisOf([])).toEqual([0, 1]);
    expect(
      Object.is(
        axisOf([-1, 1]).find((tick) => tick === 0),
        0,
      ),
    ).toBe(true);
  });

  it("counts in whole steps", () => {
    for (const most of [1, 2, 3, 10, 11, 100]) {
      const axis = axisOf([most], true);
      expect(axis.every(Number.isInteger), axis.join()).toBe(true);
      expect(axis.at(-1)).toBeGreaterThanOrEqual(most);
      expect(axis.length).toBeLessThanOrEqual(6);
    }
  });

  it("places what is less than nothing below the line of 0", () => {
    const at = placeOn(axisOf([-4.5, 10]));
    expect([at(-5), at(10)]).toEqual([0, 100]);
    expect(at(0)).toBeCloseTo(100 / 3);
  });
});

describe("series", () => {
  const series = [seriesOf("rot", 3), seriesOf("weiß", 4)];
  const split = (...amounts: (number | null)[]) =>
    amounts.map((amount) => ({ count: amount === null ? 0 : 1, amount }));
  const drawn = (
    parts: [number, (number | null)[]][],
    summary: "count" | "sum" | "average" = "sum",
  ) =>
    drawingOf({
      summary,
      series,
      parts: parts.map(([amount, amounts], n) =>
        partOf(`p${n}`, amount, { split: split(...amounts) }),
      ),
    });

  it("stand on each other only where they come to the part", () => {
    expect(
      isStacked(
        drawn([
          [3, [1, 2]],
          [4, [4, null]],
        ]),
      ),
    ).toBe(true);
    expect(isStacked(drawn([[0.3, [0.1, 0.2]]]))).toBe(true);
    // Less than nothing has no place in a stack.
    expect(isStacked(drawn([[1, [3, -2]]]))).toBe(false);
    // An entry with several values is in both of them.
    expect(isStacked(drawn([[3, [3, 2]]], "count"))).toBe(false);
    expect(isStacked(drawn([[3, [1, 2]]], "average"))).toBe(false);
  });

  it("have a mark for each amount that there is", () => {
    const drawing = drawn([
      [3, [1, 2]],
      [4, [4, null]],
    ]);
    expect(
      marksOf(drawing).map(({ part, series }) => [part?.key, series?.key]),
    ).toEqual([
      ["p0", "rot"],
      ["p0", "weiß"],
      ["p1", "rot"],
    ]);
    expect(markOf(drawing, { group: "p0", second: "weiß" })).toMatchObject({
      amount: 2,
      series: series[1],
    });
    expect(markOf(drawing, { second: "weiß" })).toMatchObject({ amount: 4 });
    expect(markOf(drawing, {})).toMatchObject(drawing.total);
    expect(markOf(drawing, { group: "gone" })).toBeNull();
  });
});

it("has no mark for what stands beside the drawing or cannot be in it", () => {
  const parts = [
    partOf("früher", 5, { isAside: true }),
    partOf("a", 5),
    partOf("b", 0),
    partOf("c", -2),
    partOf("d", null),
  ];
  const keys = (kind: "column" | "line" | "ring" | "number") =>
    marksOf(drawingOf({ kind, parts })).map(({ part }) => part?.key);
  expect(keys("column")).toEqual(["a", "b", "c", "d"]);
  expect(keys("line")).toEqual(["a", "b", "c"]);
  expect(keys("ring")).toEqual(["a"]);
  expect(keys("number")).toEqual([undefined]);
});
