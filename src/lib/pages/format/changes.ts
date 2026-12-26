/** What differs between two states of a page, block by block. Blocks are the same if they have the same ID. */

import { longestIncreasing } from "./match-sequence";
import { descendants, type Item } from "./match-tree";

export type Change =
  | {
      change: "added" | "changed" | "moved" | "removed";
      id: string | null;
      type: string;
    }
  | { change: "converted"; id: string; type: string; from: string };

/**
 * In document order, the removed ones at the end. A block is `changed` if its own text or attributes are different,
 * not if only a block inside of it is. A moved block can also be changed. `id` is `null` for a block of an unknown type
 * without one.
 */
export function listChanges(
  base: Item,
  result: Item,
  before: Map<string, Item>,
): Change[] {
  const changes: Change[] = [];
  const add = (
    change: "added" | "changed" | "moved" | "removed",
    { id = null, node: { type } }: Omit<Item, "id"> & { id?: string | null },
  ) => changes.push({ change, id, type });

  const nameless = listNameless(base);
  const moved = findMoved(result, before);
  for (const item of descendants(result)) {
    const { id, own, node } = item;
    if (id === undefined) {
      if (!nameless.get(own)?.pop()) add("added", item);
      continue;
    }
    const was = before.get(id);
    if (!was) {
      add("added", item);
      continue;
    }
    if (moved.has(item)) add("moved", item);
    const from = was.node.type;
    if (from !== node.type) {
      changes.push({ change: "converted", id, type: node.type, from });
    } else if (was.own !== own) add("changed", item);
  }
  const kept = new Set(descendants(result).map(({ id }) => id));
  for (const item of descendants(base)) {
    if (item.id !== undefined && !kept.has(item.id)) add("removed", item);
  }
  for (const rest of nameless.values()) {
    for (const item of rest) add("removed", item);
  }
  return changes;
}

function listNameless(base: Item): Map<string, Item[]> {
  const result = new Map<string, Item[]>();
  for (const item of descendants(base)) {
    if (item.id !== undefined) continue;
    const list = result.get(item.own);
    if (list) list.push(item);
    else result.set(item.own, [item]);
  }
  return result;
}

/** Blocks with another parent, and as few as possible of those whose order under the same parent is different. */
export function findMoved(result: Item, before: Map<string, Item>): Set<Item> {
  const moved = new Set<Item>();
  for (const parent of [result, ...descendants(result)]) {
    const known = parent.children.flatMap((item) => {
      const was = before.get(item.id ?? "");
      return was ? [{ item, was }] : [];
    });
    const stayed = known.filter(({ was }) => was.parent!.id === parent.id);
    const order = longestIncreasing(stayed.map(({ was }) => was.index));
    const inOrder = new Set(order.map((index) => stayed[index]!.item));
    for (const { item } of known) if (!inOrder.has(item)) moved.add(item);
  }
  return moved;
}
