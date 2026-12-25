import { NodeSelection, Selection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type { Mark } from "../drag";
import { blocksAround, selectedBlocks, type Blocks } from "./block-range";

/** So near to the edge of a block it is the block itself that is meant, not one inside of it. */
const EDGE = 6;

/** The selection that the block at this height would have. */
export function selectionAt(
  view: EditorView,
  x: number,
  y: number,
): Selection | null {
  const { left, right } = view.dom.getBoundingClientRect();
  const inside = Math.max(left + 2, Math.min(x, right - 2));
  const place = view.posAtCoords({ left: inside, top: y });
  if (!place) return null;
  const { doc } = view.state;
  const node = place.inside >= 0 ? doc.nodeAt(place.inside) : null;
  return node?.isBlock && node.isAtom
    ? NodeSelection.create(doc, place.inside)
    : Selection.near(doc.resolve(place.pos));
}

/**
 * The place before or behind a block that is meant at a point of the window, the innermost one that is taken.
 * `isOwn`: there is none beside or inside of these blocks.
 */
export function placeBetween(
  view: EditorView,
  { x, y }: { x: number; y: number },
  isTaken: (pos: number) => boolean,
  isOwn: (blocks: Blocks) => boolean = () => false,
): { pos: number; blocks: Blocks; isBefore: boolean; mark: Mark } | null {
  const { doc } = view.state;
  const selection = selectionAt(view, x, y);
  if (!selection) return null;
  let found: ReturnType<typeof placeBetween> = null;
  let blocks = selectedBlocks({ doc, selection });
  for (; blocks; blocks = blocksAround(blocks)) {
    const { start, end } = blocks;
    if (isOwn(blocks)) return null;
    const dom = view.nodeDOM(start);
    if (!(dom instanceof HTMLElement)) continue;
    const { left, top, bottom, width } = dom.getBoundingClientRect();
    const isBefore = y < (top + bottom) / 2;
    const pos = isBefore ? start : end;
    if (!isTaken(pos)) continue;
    const isAtEdge = y < top + EDGE || y > bottom - EDGE;
    if (!found || isAtEdge) {
      const mark = { left, top: isBefore ? top : bottom, width };
      found = { pos, blocks, isBefore, mark };
    }
  }
  return found;
}
