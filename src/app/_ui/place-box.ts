const GAP = 4;
const MARGIN = 8;
/** Two entries: less is no use. */
const MIN_HEIGHT = 88;

/** The part of the window that is seen, also with an on-screen keyboard or zoomed in. */
export function seenArea() {
  const view = window.visualViewport;
  return {
    left: view?.offsetLeft ?? 0,
    top: view?.offsetTop ?? 0,
    width: view?.width ?? window.innerWidth,
    height: view?.height ?? window.innerHeight,
  };
}

/**
 * Puts a fixed box beside something, on the side where there is room. It stays in the part of the window that is seen
 * and is as low as that needs.
 */
export function placeBox(
  box: HTMLElement,
  anchor: { left: number; right?: number; top: number; bottom: number },
  prefers: "below" | "above" = "below",
): void {
  const seen = seenArea();
  box.style.maxHeight = "";
  const height = box.offsetHeight;
  const right = seen.left + seen.width - MARGIN;
  const end = seen.top + seen.height - MARGIN;
  const below = end - anchor.bottom - GAP;
  const above = anchor.top - GAP - seen.top - MARGIN;
  const isBelow =
    prefers === "below"
      ? height <= below || below >= above
      : height > above && below > above;
  const room = Math.max(MIN_HEIGHT, isBelow ? below : above);
  const used = Math.min(height, room);
  const top = isBelow ? anchor.bottom + GAP : anchor.top - GAP - used;
  if (height > room) box.style.maxHeight = `${room}px`;
  // Where it does not fit from the left edge of the anchor, it ends at its right edge.
  const width = box.offsetWidth;
  const left =
    anchor.left + width > right && anchor.right !== undefined
      ? anchor.right - width
      : anchor.left;
  box.style.left = `${Math.max(seen.left + MARGIN, Math.min(left, right - width))}px`;
  box.style.top = `${Math.max(seen.top + MARGIN, Math.min(top, end - used))}px`;
}
