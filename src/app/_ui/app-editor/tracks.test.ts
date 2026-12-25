import { expect, it } from "vitest";
import { boxOf, placeAt, rowNear, rowTop, sizeAt, type Tracks } from "./tracks";

/** Columns of 100 pixels with their gap, the second row has grown. */
const tracks: Tracks = {
  ...{ width: 1_188, gap: 12, row: 44, rows: [44, 144, 44] },
};

it("finds the row whose edge is closest, also where rows have grown and behind them", () => {
  expect([0, 1, 2, 3, 5].map((at) => rowTop(tracks, at))).toEqual([
    0, 56, 212, 268, 380,
  ]);
  expect(
    [-90, 0, 27, 29, 130, 140, 268, 297, 380].map((top) =>
      rowNear(tracks, top),
    ),
  ).toEqual([0, 0, 0, 1, 1, 2, 3, 4, 5]);
});

it("leads from a place to its box and back", () => {
  const empty: Tracks = { ...tracks, rows: [] };
  for (const one of [tracks, empty]) {
    for (const rect of [
      { x: 0, y: 0, w: 12, h: 1 },
      { x: 4, y: 1, w: 3, h: 2 },
      { x: 11, y: 7, w: 1, h: 5 },
    ]) {
      const box = boxOf(one, rect);
      const { x, y, w, h } = rect;
      expect(placeAt(one, box)).toEqual({ x, y });
      const corner = {
        right: box.left + box.width,
        bottom: box.top + box.height,
      };
      expect(sizeAt(one, rect, corner)).toEqual({ w, h });
    }
  }
});
