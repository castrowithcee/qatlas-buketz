import { describe, expect, it } from "vitest";
import { MAX_SCALE, pan, WHOLE, zoom } from "./zoom";

const box = { width: 200, height: 100 };
const middle = { x: 0, y: 0 };

describe("zoom", () => {
  it("stays between the whole picture and the largest", () => {
    expect(zoom(WHOLE, 0.5, middle, box)).toEqual(WHOLE);
    expect(zoom(WHOLE, 100, middle, box).scale).toBe(MAX_SCALE);
  });

  it("keeps the point under the pointer in place", () => {
    expect(zoom(WHOLE, 2, { x: 50, y: 20 }, box)).toEqual({
      scale: 2,
      x: -50,
      y: -20,
    });
  });

  it("returns to the middle with the whole picture", () => {
    const near = zoom(WHOLE, 4, { x: 100, y: 50 }, box);
    expect(zoom(near, 1 / 4, middle, box)).toEqual(WHOLE);
  });

  it("moves no further than the edges of the picture", () => {
    expect(pan({ scale: 2, x: 0, y: 0 }, { x: 500, y: -500 }, box)).toEqual({
      scale: 2,
      x: 100,
      y: -50,
    });
    expect(pan(WHOLE, { x: 10, y: 10 }, box)).toEqual(WHOLE);
  });
});
