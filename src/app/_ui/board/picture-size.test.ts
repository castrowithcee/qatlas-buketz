import { expect, it } from "vitest";
import { pictureSize } from "./picture-size";

it("draws a small board twice as large and a huge one smaller", () => {
  expect(pictureSize(100, 50)).toEqual({ width: 200, height: 100, scale: 2 });
  const huge = pictureSize(40_000, 30_000);
  expect(huge.width).toBeLessThanOrEqual(8192);
  expect(huge.width * huge.height).toBeLessThanOrEqual(16_000_000);
});
