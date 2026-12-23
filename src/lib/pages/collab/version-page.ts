/** What comparing and restoring versions have in common: which blocks of two pages are the same. */

import { assignBlockIds } from "../format/ids";
import { Matcher } from "../format/match";
import {
  buildTree,
  descendants,
  type Item,
  type Keys,
} from "../format/match-tree";
import { PLACEHOLDER, type Page, type UnknownNode } from "../format/types";
import { blockIdFrom } from "./repair";
import { digestOf } from "./state";

/** The blocks of a page. Other than for Markdown, what stands in an unknown block counts as well. */
export function treeOf(page: Page): Item {
  const root = buildTree((page.content ?? []) as UnknownNode[], new Map());
  for (const item of descendants(root)) {
    if (item.type === PLACEHOLDER) item.own = digestOf(item.node);
  }
  return root;
}

export function itemsById(root: Item): Map<string, Item> {
  const items = descendants(root).filter(({ id }) => id !== undefined);
  return new Map(items.map((item) => [item.id!, item]));
}

/**
 * A page that was read from Markdown has IDs that say nothing. Here each block gets the ID of the block in `base` that
 * it most likely was, as if an agent had written the page over `base`. All others get an ID that `base` does not have.
 */
export function adoptIds(page: Page, base: Page): Page {
  const known = new Set(itemsById(treeOf(base)).keys());
  const old: string[] = [];
  const strip = (node: UnknownNode): UnknownNode => {
    const { attrs: { id, ...attrs } = {}, content, ...rest } = node;
    if (typeof id === "string") old.push(id);
    return {
      ...rest,
      ...(Object.keys(attrs).length > 0 && { attrs }),
      ...(content && { content: (content as UnknownNode[]).map(strip) }),
    };
  };
  const content = ((page.content ?? []) as UnknownNode[]).map(strip);

  const keys: Keys = new Map();
  const matches = new Matcher({
    base: buildTree((base.content ?? []) as UnknownNode[], keys),
    draft: buildTree(content, keys, true),
    keys,
    schema: "page",
    outside: new Map(),
  });
  for (const [item, was] of matches.before) {
    if (item.parent && was.id !== undefined) {
      item.node.attrs = { ...item.node.attrs, id: was.id };
    }
  }
  let count = 0;
  const createId = () => {
    let id: string;
    do id = blockIdFrom(`${old[0]}:${count++}`);
    while (known.has(id));
    return id;
  };
  return assignBlockIds({ ...page, content }, createId) as Page;
}
