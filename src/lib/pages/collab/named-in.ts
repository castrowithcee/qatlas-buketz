import type { Target } from "./targets";

/**
 * Whether Yjs updates write an object into the page, also one that is gone again after them. They hold
 * every attribute as plain text, and what they only remove not at all.
 */
export function isNamedIn(updates: Uint8Array[]): (target: Target) => boolean {
  const texts = updates.map((update) =>
    Buffer.from(update).toString("latin1").toLowerCase(),
  );
  return ({ id }) => texts.some((text) => text.includes(id.toLowerCase()));
}
