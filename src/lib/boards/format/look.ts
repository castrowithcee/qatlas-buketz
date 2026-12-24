/** The background and grid of a board. They belong to the board itself, not to its elements. */

import type { BoardAppState } from "./file";

export interface BoardLook {
  background: string;
  gridSize: number | null;
  gridEnabled: boolean;
}

export const MAX_GRID_SIZE = 1_000;

const NAMED = new Set(
  "transparent black white gray grey red green blue yellow orange purple pink brown cyan magenta".split(
    " ",
  ),
);
const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export const isColor = (value: unknown): value is string =>
  typeof value === "string" && (HEX.test(value) || NAMED.has(value));

export const appStateOf = (look: BoardLook): BoardAppState => ({
  viewBackgroundColor: look.background,
  gridSize: look.gridSize,
  gridModeEnabled: look.gridEnabled,
});

/** What a file says, as a board can hold it. */
export function lookOf(state: BoardAppState): BoardLook {
  const { viewBackgroundColor: background, gridModeEnabled } = state;
  const gridSize = Math.round(state.gridSize ?? 0);
  return {
    background: isColor(background) ? background : "#ffffff",
    gridSize: gridSize < 1 ? null : Math.min(gridSize, MAX_GRID_SIZE),
    gridEnabled: gridModeEnabled,
  };
}
