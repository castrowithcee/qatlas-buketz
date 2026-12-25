import type { Rect } from "@/lib/apps/format";
import { COLUMNS } from "@/lib/apps/format";

/**
 * Where the columns and rows of a grid are, in pixels from its upper left corner. Rows grow with what is in them, so
 * they are measured, and those behind the measured ones have the least height.
 */
export type Tracks = {
  width: number;
  gap: number;
  /** Heights from the first row on. */
  rows: readonly number[];
  /** The least height of a row. */
  row: number;
};

const column = ({ width, gap }: Tracks) => (width + gap) / COLUMNS;

export function rowTop({ rows, row, gap }: Tracks, at: number): number {
  const measured = rows.slice(0, at).reduce((sum, one) => sum + one + gap, 0);
  return measured + Math.max(0, at - rows.length) * (row + gap);
}

/** The row whose upper edge is closest. */
export function rowNear(tracks: Tracks, top: number): number {
  const { rows, row, gap } = tracks;
  let edge = 0;
  for (const [at, height] of rows.entries()) {
    if (top < edge + (height + gap) / 2) return at;
    edge += height + gap;
  }
  return rows.length + Math.max(0, Math.round((top - edge) / (row + gap)));
}

type Box = { left: number; top: number; width: number; height: number };

/** Of a place without regard to what is in it, which may be higher. */
export function boxOf(tracks: Tracks, { x, y, w, h }: Rect): Box {
  const top = rowTop(tracks, y);
  return {
    ...{ left: x * column(tracks), top },
    width: w * column(tracks) - tracks.gap,
    height: rowTop(tracks, y + h) - tracks.gap - top,
  };
}

/** Where something lands whose upper left corner is there. */
export const placeAt = (
  tracks: Tracks,
  { left, top }: Pick<Box, "left" | "top">,
): Pick<Rect, "x" | "y"> => ({
  x: Math.round(left / column(tracks)),
  y: rowNear(tracks, top),
});

/** How large a block at this place is once its lower right corner is there. */
export const sizeAt = (
  tracks: Tracks,
  { x, y }: Pick<Rect, "x" | "y">,
  { right, bottom }: { right: number; bottom: number },
): Pick<Rect, "w" | "h"> => ({
  w: Math.round((right + tracks.gap) / column(tracks)) - x,
  h: rowNear(tracks, bottom + tracks.gap) - y,
});

/** As the browser lays the grid out right now. Its rows have to be named one by one. */
export function measure(grid: HTMLElement): Tracks {
  const { gridTemplateRows, rowGap } = getComputedStyle(grid);
  const rows = gridTemplateRows.split(" ").map(parseFloat);
  const root = parseFloat(getComputedStyle(document.documentElement).fontSize);
  return {
    width: grid.getBoundingClientRect().width,
    gap: parseFloat(rowGap) || 0,
    rows: rows.some(Number.isNaN) ? [] : rows,
    row: ROW_REM * (root || 16),
  };
}

/** The same as for those who use the app, see AppGrid. */
export const ROW_REM = 2.75;
