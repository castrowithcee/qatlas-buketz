/**
 * Reads single blocks of the stored page back from their own Markdown. Blocks are matched by what is stored, which
 * should be what their Markdown reads as. If the converter ever gets one wrong, this still shows that its Markdown did
 * not change.
 */

import { buildTree, shownId, type Item, type Keys } from "./match-tree";
import { markdownToPage } from "./read";
import { NODES } from "./schema";
import { FORMAT_VERSION, type UnknownNode } from "./types";
import type { SchemaName } from "./validate";
import { pageToMarkdown } from "./write";

/** The blocks as Markdown gives them, `null` if there is no way to tell. */
function readBack(
  nodes: UnknownNode[],
  keys: Keys,
  schema: SchemaName,
): Item[] | null {
  const page = {
    formatVersion: FORMAT_VERSION,
    type: "doc" as const,
    content: nodes,
  };
  const result = markdownToPage(pageToMarkdown(page), schema);
  return result.ok
    ? buildTree(result.page.content ?? [], keys, true).children
    : null;
}

export function readsAsStored(
  items: Item[],
  keys: Keys,
  schema: SchemaName,
): boolean {
  const read = readBack(
    items.map(({ node }) => node),
    keys,
    schema,
  );
  return (
    read?.length === items.length &&
    read.every(
      (item, index) =>
        item.key === items[index]!.key &&
        shownId(item, true) === shownId(items[index]!, false),
    )
  );
}

/** What the reader makes of one block. Items of a list are read inside of it, other parts are not read alone. */
export function readAlone(
  item: Item,
  keys: Keys,
  schema: SchemaName,
): Item[] | null {
  const { node, parent } = item;
  if (NODES.get(node.type)?.group !== "part") {
    return readBack([node], keys, schema);
  }
  if (node.type !== "listItem" && node.type !== "taskItem") return null;
  const list = { ...parent!.node, content: [node] };
  return readBack([list], keys, schema)?.[0]?.children ?? null;
}
