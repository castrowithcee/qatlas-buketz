import { childPlace, isBlockAt, isObject, NODES, type Place } from "./schema";

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const CHARACTERS = `${LETTERS}0123456789`;
const LENGTH = 12;

export function isBlockId(value: unknown): value is string {
  return typeof value === "string" && /^[a-z][a-z0-9]{11}$/.test(value);
}

export function createBlockId(): string {
  let id = "";
  const bytes = new Uint8Array(2 * LENGTH);
  while (id.length < LENGTH) {
    for (const byte of globalThis.crypto.getRandomValues(bytes)) {
      const set = id === "" ? LETTERS : CHARACTERS;
      // Bytes above the last full multiple would favour the first characters.
      if (byte < 256 - (256 % set.length) && id.length < LENGTH) {
        id += set[byte % set.length];
      }
    }
  }
  return id;
}

/**
 * What is wrong with the ID of a node, given the IDs seen before it in document order. Adds a good ID to `seen`.
 * A known block needs one. An unknown block may have none, and below an unknown block only duplicates count.
 */
export function idProblem(
  node: Record<string, unknown>,
  place: Place,
  seen: Set<string>,
): "id_missing" | "id_invalid" | "id_duplicate" | null {
  const known = NODES.get(node.type as string);
  if (!isBlockAt(node, place) || (known && !known.id)) return null;
  const attrs = isObject(node.attrs) ? node.attrs : {};
  if (!Object.hasOwn(attrs, "id")) {
    return known && place !== "opaque" ? "id_missing" : null;
  }
  const { id } = attrs;
  if (!isBlockId(id)) return place === "opaque" ? null : "id_invalid";
  if (seen.has(id)) return "id_duplicate";
  seen.add(id);
  return null;
}

/**
 * A copy of the page in which every missing, invalid or repeated block ID is replaced. The first place in the
 * document keeps an ID. Takes any input; what is no node stays as it is.
 */
export function assignBlockIds<T>(page: T, createId = createBlockId): T {
  const seen = new Set<string>();
  const result: unknown[] = [page];
  // A stack instead of recursion: the input may be nested arbitrarily deep.
  const stack: [unknown[], number, Place][] = [[result, 0, "block"]];
  while (stack.length > 0) {
    const [list, index, place] = stack.pop()!;
    const source = list[index];
    if (!isObject(source) || typeof source.type !== "string") continue;
    const node = { ...source };
    list[index] = node;
    const isRoot = list === result;
    if (!isRoot && idProblem(node, place, seen)) {
      let id = createId();
      while (seen.has(id)) id = createId();
      seen.add(id);
      node.attrs = { ...(isObject(node.attrs) ? node.attrs : {}), id };
    }
    if (Array.isArray(node.content)) {
      const content = node.content.slice();
      node.content = content;
      const below = isRoot ? "block" : childPlace(node, place);
      for (let i = content.length - 1; i >= 0; i--) {
        stack.push([content, i, below]);
      }
    }
  }
  return result[0] as T;
}
