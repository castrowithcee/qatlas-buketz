/** How large the PNG of a board is. */

/** Browsers refuse or fail silently beyond these. */
const MAX_SIDE = 8192;
const MAX_AREA = 16_000_000;

/** Twice the size on the board, less for a large one. */
export function pictureSize(width: number, height: number, side = MAX_SIDE) {
  const scale = Math.min(
    2,
    side / Math.max(width, height),
    Math.sqrt(MAX_AREA / (width * height)),
  );
  return {
    width: Math.floor(width * scale),
    height: Math.floor(height * scale),
    scale,
  };
}
