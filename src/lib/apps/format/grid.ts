/** Where the blocks of a page lie. */

export const COLUMNS = 12;
export const MAX_ROWS = 1_000;
export const MAX_BLOCK_ROWS = 60;

export type Rect = { x: number; y: number; w: number; h: number };

const overlap = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Row by row, as they are read, stand below each other and are reached by key. */
export const inReadingOrder = <T extends Pick<Rect, "x" | "y">>(
  all: readonly T[],
): T[] => [...all].sort((a, b) => a.y - b.y || a.x - b.x);

/** The first two that lie on each other. */
export function firstOverlap<T extends Rect>(
  all: readonly T[],
): readonly [T, T] | null {
  const sorted = inReadingOrder(all);
  for (const [at, one] of sorted.entries()) {
    for (const other of sorted.slice(at + 1)) {
      if (other.y >= one.y + one.h) break;
      if (overlap(one, other)) return [one, other];
    }
  }
  return null;
}

/** A whole number between the two, the lower one when there is no room. */
const between = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, Math.round(value)));

/** The same size at another place of the page. */
export const movedTo = <T extends Rect>(one: T, x: number, y: number): T => ({
  ...one,
  x: between(x, 0, COLUMNS - one.w),
  y: between(y, 0, MAX_ROWS - one.h),
});

/** The same place with another size, as far as there is room to the right and below. */
export const sizedTo = <T extends Rect>(one: T, w: number, h: number): T => ({
  ...one,
  w: between(w, 1, COLUMNS - one.x),
  h: between(h, 1, Math.min(MAX_BLOCK_ROWS, MAX_ROWS - one.y)),
});

/**
 * Lays one block where it is wanted, new or known by its id. Those in its way go down, just as far as they have to, and
 * none goes up. `all` is how the blocks lay before the movement began, so that they come back once the way is free.
 * Null when one of them would end below the last row. A block that stays where it is stays the same object.
 */
export function layDown<T extends Rect & { id: string }>(
  all: readonly T[],
  wanted: T,
): T[] | null {
  const laid = new Map([[wanted.id, wanted]]);
  for (const one of inReadingOrder(all)) {
    if (one.id === wanted.id) continue;
    let { y } = one;
    for (;;) {
      const inTheWay = [...laid.values()].find((other) =>
        overlap({ ...one, y }, other),
      );
      if (!inTheWay) break;
      y = inTheWay.y + inTheWay.h;
    }
    if (y + one.h > MAX_ROWS) return null;
    laid.set(one.id, y === one.y ? one : { ...one, y });
  }
  const isNew = !all.some(({ id }) => id === wanted.id);
  return [...all, ...(isNew ? [wanted] : [])].map(({ id }) => laid.get(id)!);
}

/** The first place, row by row, where a block of this size lies on no other one. Null when the page is full. */
export function firstFree(
  all: readonly Rect[],
  { w, h }: Pick<Rect, "w" | "h">,
): Pick<Rect, "x" | "y"> | null {
  // Going up from a free place ends at the top or below a block.
  const rows = [...new Set([0, ...all.map((one) => one.y + one.h)])]
    .filter((y) => y + h <= MAX_ROWS)
    .sort((a, b) => a - b);
  for (const y of rows) {
    for (let x = 0; x + w <= COLUMNS; x++) {
      if (!all.some((one) => overlap(one, { x, y, w, h }))) return { x, y };
    }
  }
  return null;
}
