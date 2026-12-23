import * as Y from "yjs";
import { COLLAB_MESSAGE_MAX_BYTES } from "@/lib/pages/collab-protocol";

/** The rest is for what a message holds besides the changes. */
export const PART_BYTES = COLLAB_MESSAGE_MAX_BYTES - 1_000;

/** How many of the changes, from the first on, fit into one message. One is never cut, so it is at least one. */
export function countTogether(changes: readonly Uint8Array[]): number {
  let bytes = 0;
  const end = changes.findIndex(
    ({ length }, index) => (bytes += length) > PART_BYTES && index > 0,
  );
  return end < 0 ? changes.length : end;
}

/** The same changes as few updates, each small enough for a message as long as no change is larger by itself. */
export function joinChanges(changes: readonly Uint8Array[]): Uint8Array[] {
  const parts: Uint8Array[] = [];
  for (let from = 0; from < changes.length;) {
    const rest = changes.slice(from);
    const count = countTogether(rest);
    parts.push(Y.mergeUpdates(rest.slice(0, count)));
    from += count;
  }
  return parts;
}
