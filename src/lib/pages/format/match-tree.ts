/** Blocks as a tree that two states of a page can be compared by. */

import { canonicalInline, markKey } from "./canonical";
import { NODES } from "./schema";
import {
  FORMAT_VERSION,
  PLACEHOLDER,
  type Inline,
  type Mark,
  type UnknownNode,
} from "./types";
import { trimBlanks } from "./trim-ends";
import { isPlaceholder, pageToMarkdown } from "./write";

/** A block with an ID of its own. Cells, title and content of a details block belong to the block around them. */
export interface Item {
  node: UnknownNode;
  /** The type of the node, or `unsupported` where Markdown can only name the block. */
  type: string;
  id?: string;
  /** Equal for equal attributes and text, without ID and blocks inside. */
  own: string;
  /** Equal for equal content, blocks inside and the IDs they show in Markdown included. */
  key: number;
  /** Number of blocks, itself included. */
  size: number;
  children: Item[];
  parent?: Item;
  index: number;
}

/** Blocks that Markdown shows as a directive with its ID. */
const SHOWS_ID = new Set([
  "callout",
  "details",
  "columns",
  "image",
  "file",
  "base",
  "app",
  "board",
  "form",
  "button",
  "bookmark",
  PLACEHOLDER,
]);

export const shownId = ({ type, id = "" }: Item, isRead: boolean) =>
  isRead || SHOWS_ID.has(type) ? id : "";

/** Trees are comparable when they are built with the same numbers. */
export type Keys = Map<string, number>;

/**
 * `read` is what the reader gave: there every ID was written in the Markdown. In a stored page only some IDs are
 * visible in it.
 */
export function buildTree(
  nodes: UnknownNode[],
  keys: Keys,
  isRead = false,
): Item {
  const create = (
    node: UnknownNode,
    index: number,
    parent: Item | undefined,
  ): Item => {
    const isNamed: boolean = isPlaceholder(node);
    const type = isNamed ? PLACEHOLDER : node.type;
    const id = node.attrs?.id as string | undefined;
    const item: Item = {
      node,
      type,
      ...(id !== undefined && { id }),
      own: "",
      key: 0,
      size: 1,
      children: [],
      parent,
      index,
    };
    item.own = describeOwn(item);
    return fill(item, type === PLACEHOLDER ? [] : blocksOf(node));
  };
  const fill = (item: Item, children: UnknownNode[]): Item => {
    item.children = children.map((child, index) => create(child, index, item));
    const inside = item.children.map(
      (child) => `${child.key}#${shownId(child, isRead)}`,
    );
    const text = `${inside.join()} ${item.own}`;
    item.key = keys.get(text) ?? keys.size;
    keys.set(text, item.key);
    for (const { size } of item.children) item.size += size;
    return item;
  };
  const root: Item = {
    node: { type: "doc" },
    type: "doc",
    own: "",
    key: 0,
    size: 1,
    children: [],
    index: 0,
  };
  return fill(root, nodes);
}

/** All blocks below, in document order. */
export function descendants(item: Item): Item[] {
  const result: Item[] = [];
  const visit = (from: Item) => {
    for (const child of from.children) {
      result.push(child);
      visit(child);
    }
  };
  visit(item);
  return result;
}

const listOf = (node: UnknownNode | undefined) =>
  (node?.content ?? []) as UnknownNode[];

const holdsBlocks = ({ type }: UnknownNode) => {
  const content = NODES.get(type)?.content;
  return (
    type !== "tableRow" &&
    (typeof content === "object" || content === "blocks" || content === "item")
  );
};

function blocksOf(node: UnknownNode): UnknownNode[] {
  if (node.type === "details") return listOf(listOf(node)[1]);
  return holdsBlocks(node) ? listOf(node) : [];
}

/** The node with other blocks inside. */
export function withBlocks(
  node: UnknownNode,
  blocks: UnknownNode[],
): UnknownNode {
  if (node.type === "details") {
    const [summary, content] = listOf(node);
    return { ...node, content: [summary, { ...content, content: blocks }] };
  }
  return holdsBlocks(node) ? { ...node, content: blocks } : node;
}

/** The texts that stand in the block itself, for a table row one for each cell. */
export function textsOf({ type, node }: Item): Inline[][] {
  if (type === "tableRow") {
    return listOf(node).map((cell) => listOf(cell) as Inline[]);
  }
  if (type === "details") return [listOf(listOf(node)[0]) as Inline[]];
  return type === "paragraph" || type === "heading" || type === "codeBlock"
    ? [listOf(node) as Inline[]]
    : [];
}

function describeOwn(item: Item): string {
  const { node, type, id } = item;
  if (type === PLACEHOLDER) {
    // Without an ID, type and text are all that Markdown shows of it.
    return id === undefined ? writeAlone(node) : `::${id}`;
  }
  const cells = type === "tableRow" ? listOf(node).map(describeAttributes) : [];
  return JSON.stringify([
    describeAttributes(node),
    cells,
    textsOf(item).map((nodes) => describeText(nodes, type === "codeBlock")),
  ]);
}

const writeAlone = (node: UnknownNode) =>
  pageToMarkdown({
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content: [node],
  });

const describeAttributes = ({ type, attrs = {} }: UnknownNode) => [
  type,
  // The database does not keep the order of attributes.
  Object.entries(attrs)
    .filter(([name]) => name !== "id")
    .toSorted(([a], [b]) => (a < b ? -1 : 1)),
];

/** Whitespace and breaks at the end say nothing, and Markdown that a reader got may be without them. */
function trimmed(nodes: Inline[]): Inline[] {
  const result = canonicalInline(nodes);
  for (let last = result.at(-1); last; last = result.at(-1)) {
    if (last.type === "hardBreak") result.pop();
    else if (last.type !== "text") break;
    else if (last.marks?.some((mark) => (mark as Mark).type === "code")) break;
    else {
      const text = trimBlanks(last.text);
      if (text === "") result.pop();
      else {
        last.text = text;
        break;
      }
    }
  }
  return result;
}

const describeText = (nodes: Inline[], isCode = false) =>
  (isCode ? canonicalInline(nodes) : trimmed(nodes)).map((node) => [
    describeAttributes(node as UnknownNode),
    node.type === "text" ? node.text : "",
    (node.marks ?? []).map((mark) => markKey(mark as Mark)),
  ]);

export const describeCell = (cell: UnknownNode) =>
  JSON.stringify([
    describeAttributes(cell),
    describeText(listOf(cell) as Inline[]),
  ]);

/** What two blocks are compared by when they are not equal. */
export function plainTextOf(item: Item): string {
  const own = textsOf(item).map((nodes) =>
    nodes.map((node) => (node.type === "text" ? node.text : " ")).join(""),
  );
  return [...own, ...item.children.map(plainTextOf)].join("\n");
}
