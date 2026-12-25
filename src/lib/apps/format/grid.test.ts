import { describe, expect, it } from "vitest";
import {
  COLUMNS,
  firstFree,
  firstOverlap,
  layDown,
  MAX_BLOCK_ROWS,
  MAX_ROWS,
  movedTo,
  sizedTo,
  type Rect,
} from "./grid";

type Block = Rect & { id: string };
const at = (id: string, x: number, y: number, w: number, h: number): Block => ({
  ...{ id, x, y, w, h },
});
const places = (all: Block[] | null) =>
  Object.fromEntries(all!.map(({ id, x, y, w, h }) => [id, [x, y, w, h]]));

/** Always the same numbers, so that a failure can be repeated. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}
function anyPage(next: (below: number) => number): Block[] {
  let all: Block[] = [];
  for (let n = 0; n < 3 + next(25); n++) {
    const w = 1 + next(COLUMNS);
    const one = at(`b${n}`, next(COLUMNS - w + 1), next(40), w, 1 + next(6));
    all = layDown(all, one)!;
  }
  return all;
}

describe("laying down a block", () => {
  const page = [
    at("a", 0, 0, 6, 2),
    at("b", 6, 0, 6, 2),
    at("c", 0, 2, 12, 3),
    at("d", 0, 8, 4, 1),
  ];

  it("sends those in its way down and leaves the empty rows of all others", () => {
    expect(places(layDown(page, at("a", 0, 1, 6, 2)))).toEqual({
      a: [0, 1, 6, 2],
      b: [6, 0, 6, 2],
      c: [0, 3, 12, 3],
      d: [0, 8, 4, 1],
    });
    expect(places(layDown(page, at("b", 0, 0, 12, 7)))).toEqual({
      a: [0, 7, 6, 2],
      b: [0, 0, 12, 7],
      c: [0, 9, 12, 3],
      d: [0, 12, 4, 1],
    });
  });

  it("lets them come back once the way is free, from how they lay before", () => {
    const over = layDown(page, movedTo(page[0]!, 0, 3))!;
    expect(places(over).c).toEqual([0, 5, 12, 3]);
    expect(places(layDown(page, movedTo(page[0]!, 0, 5)))).toEqual({
      ...places(page),
      a: [0, 5, 6, 2],
    });
  });

  it("keeps the order and the objects of those that stay", () => {
    const laid = layDown(page, at("new", 0, 0, 1, 1))!;
    expect(laid.map(({ id }) => id)).toEqual(["a", "b", "c", "d", "new"]);
    expect(laid[1]).toBe(page[1]);
    expect(laid[3]).toBe(page[3]);
  });

  it("refuses what would send one below the last row", () => {
    const last = at("last", 0, MAX_ROWS - 1, 12, 1);
    expect(layDown([last], at("new", 3, MAX_ROWS - 1, 1, 1))).toBeNull();
    expect(layDown([last], at("new", 0, MAX_ROWS - 2, 1, 1))).not.toBeNull();
  });

  it("never lets two lie on each other, none goes up or aside, wherever it goes", () => {
    const next = random(7);
    for (let run = 0; run < 400; run++) {
      const all = anyPage(next);
      const chosen = all[next(all.length)]!;
      const wanted =
        run % 2 === 0
          ? movedTo(chosen, next(16) - 2, next(50) - 3)
          : sizedTo(chosen, next(16) - 1, next(12) - 1);
      const laid = layDown(all, wanted)!;
      expect(firstOverlap(laid), `run ${run}`).toBeNull();
      for (const [n, one] of laid.entries()) {
        const before = all[n]!;
        expect(one.id).toBe(before.id);
        expect(one.x + one.w).toBeLessThanOrEqual(COLUMNS);
        if (one.id === wanted.id) expect(one).toEqual(wanted);
        else {
          expect(one).toEqual({ ...before, y: one.y });
          expect(one.y).toBeGreaterThanOrEqual(before.y);
        }
      }
      // Back again nothing is left of the way there.
      expect(places(layDown(all, chosen))).toEqual(places(all));
    }
  });
});

it("moves and sizes a block within the page alone", () => {
  const one = at("a", 4, 10, 5, 3);
  expect(movedTo(one, -3, -1)).toEqual({ ...one, x: 0, y: 0 });
  expect(movedTo(one, 11, 5_000)).toEqual({
    ...one,
    x: 7,
    y: MAX_ROWS - 3,
  });
  expect(sizedTo(one, 0, -4)).toEqual({ ...one, w: 1, h: 1 });
  expect(sizedTo(one, 40, 400)).toEqual({ ...one, w: 8, h: MAX_BLOCK_ROWS });
  const low = at("a", 0, MAX_ROWS - 2, 12, 1);
  expect(sizedTo(low, 12, 9)).toEqual({ ...low, h: 2 });
});

describe("the first free place", () => {
  it("is between the others when there is room, and else below them", () => {
    const page = [at("a", 0, 0, 4, 2), at("b", 8, 0, 4, 4)];
    expect(firstFree([], { w: 12, h: 6 })).toEqual({ x: 0, y: 0 });
    expect(firstFree(page, { w: 4, h: 2 })).toEqual({ x: 4, y: 0 });
    expect(firstFree(page, { w: 5, h: 2 })).toEqual({ x: 0, y: 2 });
    expect(firstFree(page, { w: 12, h: 1 })).toEqual({ x: 0, y: 4 });
  });

  it("lies on nothing, and there is none before it", () => {
    const next = random(11);
    for (let run = 0; run < 200; run++) {
      const all = anyPage(next);
      const size = { w: 1 + next(COLUMNS), h: 1 + next(5) };
      const free = firstFree(all, size)!;
      const isFree = (x: number, y: number) =>
        firstOverlap([...all, at("new", x, y, size.w, size.h)]) === null;
      expect(isFree(free.x, free.y), `run ${run}`).toBe(true);
      for (let y = 0; y <= free.y; y++) {
        const end = y === free.y ? free.x : COLUMNS - size.w + 1;
        for (let x = 0; x < end; x++) expect(isFree(x, y)).toBe(false);
      }
    }
  });

  it("is nowhere on a full page", () => {
    const full = [at("a", 0, 0, 12, MAX_ROWS - 1)];
    expect(firstFree(full, { w: 1, h: 1 })).toEqual({ x: 0, y: MAX_ROWS - 1 });
    expect(firstFree(full, { w: 1, h: 2 })).toBeNull();
  });
});
