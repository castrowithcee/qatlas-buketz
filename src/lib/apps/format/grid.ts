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
