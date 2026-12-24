/** Changes of a board on their way to the service. */

import {
  isSame,
  type BoardElement,
  type Fields,
  type Patch,
} from "@/lib/boards/format/element";
import { COLLAB_MESSAGE_MAX_BYTES } from "@/lib/pages/collab-protocol";

/** Yjs can need more than JSON for the same numbers, and one element may have a quarter of a message. */
const PART_BYTES = COLLAB_MESSAGE_MAX_BYTES * 0.4;

/** Parts that each fit into one message. One element is never cut. */
export function splitPatches(patches: readonly Patch[]): Patch[][] {
  const encoder = new TextEncoder();
  const parts: Patch[][] = [];
  let bytes = Infinity;
  for (const patch of patches) {
    const size = encoder.encode(JSON.stringify(patch.set)).length;
    if (bytes + size > PART_BYTES) {
      parts.push([]);
      bytes = 0;
    }
    parts.at(-1)!.push(patch);
    bytes += size;
  }
  return parts;
}

const withFields = (element: BoardElement, set: Fields) =>
  Object.fromEntries(
    Object.entries({ ...element, ...set }).filter(
      ([, value]) => value !== undefined,
    ),
  ) as BoardElement;

/** One for each element, with the same outcome as all of them in their order. */
export function mergePatches(patches: Iterable<Patch>): Patch[] {
  const merged = new Map<string, Patch>();
  for (const patch of patches) {
    const { id, set, whole } = patch;
    const before = merged.get(id);
    if (!before || !set) merged.set(id, patch);
    else if (!before.set) {
      // Only a whole element comes back.
      if (whole) merged.set(id, patch);
    } else if (before.whole) {
      const element = withFields(before.whole, set);
      merged.set(id, { id, set: element, whole: element });
    } else {
      merged.set(id, {
        id,
        set: { ...before.set, ...set },
        ...(whole && { whole }),
      });
    }
  }
  return [...merged.values()];
}

/** Without what the board has already, so that nobody's later change is taken for older than this. */
export const stillMissing = (
  patches: Iterable<Patch>,
  board: { get(id: string): BoardElement | undefined },
): Patch[] =>
  mergePatches(patches).flatMap((patch): Patch[] => {
    const now = board.get(patch.id);
    if (!now) return patch.set && patch.whole ? [patch] : [];
    if (!patch.set) return [patch];
    const set = Object.fromEntries(
      Object.entries(patch.set).filter(
        ([name, value]) => !isSame(now[name], value),
      ),
    );
    return Object.keys(set).length > 0 ? [{ id: patch.id, set }] : [];
  });
