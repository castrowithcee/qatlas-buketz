/** Block IDs that depend on nothing but their input, so that everyone who reads the same state gets the same ones. */

import { createHash } from "node:crypto";
import { idProblem } from "../format/ids";
import { childPlace, isObject, type Place } from "../format/schema";
import type { UnknownNode } from "../format/types";
import { itemKey, type ReadState } from "./state";

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const CHARACTERS = `${LETTERS}0123456789`;

export function blockIdFrom(seed: string): string {
  const bytes = createHash("sha256").update(seed).digest().subarray(0, 12);
  return Array.from(bytes, (byte, index) => {
    const set = index === 0 ? LETTERS : CHARACTERS;
    return set[byte % set.length];
  }).join("");
}

/**
 * Gives every block without a valid ID of its own a new one, in the document and in `state.page`. The first place in
 * the document keeps an ID that stands there twice. Returns the new IDs.
 */
export function repairIds({ page, types }: ReadState): string[] {
  const seen = new Set<string>();
  const broken: UnknownNode[] = [];
  const visit = (nodes: unknown[], place: Place) => {
    for (const node of nodes) {
      if (!isObject(node)) continue;
      if (idProblem(node, place, seen)) broken.push(node as never);
      if (Array.isArray(node.content)) {
        visit(node.content, childPlace(node, place));
      }
    }
  };
  visit(page.content ?? [], "block");
  return broken.map((node) => {
    const element = types.get(node)!;
    const key = itemKey(element);
    let id = blockIdFrom(key);
    for (let n = 1; seen.has(id); n++) id = blockIdFrom(`${key}:${n}`);
    seen.add(id);
    element.setAttribute("id", id);
    node.attrs = { ...node.attrs, id };
    return id;
  });
}
