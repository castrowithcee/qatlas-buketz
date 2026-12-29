import { Fragment, type Node, type Schema } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { MARKS } from "@/lib/pages/format/schema";
import {
  isCell,
  isItem,
  isList,
  isPlain,
  nodesOf,
  selectedBlocks,
  type Blocks,
  type FindBlocks,
} from "./block-range";
import type { Change } from "./change";

/** What a block can be turned into. */
export type Target = {
  type: string;
  attrs?: Record<string, unknown>;
};

const TAB = "    ";

export const emptyParagraph = (schema: Schema): Node =>
  schema.nodes.paragraph!.create();

const join = (parts: Node[][], separator: () => Node[]): Node[] =>
  parts.flatMap((part, index) =>
    index > 0 ? [...separator(), ...part] : part,
  );

/** Code as text of a paragraph. */
function codeAsText({ content, type: { schema } }: Node): Node[] {
  return content.content.flatMap((node) =>
    node.isText
      ? join(
          node
            .text!.replaceAll("\t", TAB)
            .split("\n")
            .map((line) => (line ? [schema.text(line, node.marks)] : [])),
          () => [schema.nodes.hardBreak!.create()],
        )
      : [node],
  );
}

/** One paragraph for each row. What this version does not know between them stays a block. */
const rowsAsText = (table: Node): Node[] =>
  table.children.flatMap((row) => {
    if (row.type.name !== "tableRow") return [row];
    const { schema } = table.type;
    const cells = row.children
      .filter(isCell)
      .map(({ content }) => [...content.content]);
    const text = join(
      cells.filter((cell) => cell.length > 0),
      () => [schema.text(" | ")],
    );
    return [
      schema.nodes.paragraph!.create(null, text),
      ...row.children.filter((cell) => !isCell(cell)),
    ];
  });

/** What a block holds, without the block itself. Nothing that was written or placed in it is missing. */
export function blocksIn(node: Node): Node[] {
  const { paragraph } = node.type.schema.nodes;
  const { id, color, background, align } = node.attrs;
  switch (node.type.name) {
    case "heading":
      return [
        paragraph!.create({ id, color, background, align }, node.content),
      ];
    case "codeBlock":
      return [paragraph!.create({ id }, codeAsText(node))];
    case "table":
      return rowsAsText(node);
    case "bulletList":
    case "orderedList":
    case "taskList":
    case "columns":
      return node.children.flatMap((part) =>
        isItem(part) || part.type.name === "column" ? part.children : [part],
      );
    case "details":
      return node.children.flatMap((part) => {
        if (part.type.name === "detailsContent") return part.children;
        if (part.type.name !== "detailsSummary") return [part];
        return part.childCount > 0
          ? [paragraph!.create(null, part.content)]
          : [];
      });
    case "listItem":
    case "taskItem":
    case "blockquote":
    case "callout":
      return [...node.children];
    default:
      return [node];
  }
}

const WRAPPERS = ["blockquote", "callout", "details", "columns"];
const isWrapper = ({ type }: Node) => WRAPPERS.includes(type.name);

export const itemType = (list: string) =>
  list === "taskList" ? "taskItem" : "listItem";

/** The same item for another kind of list. */
export function itemFor(list: string, { type, attrs, content }: Node): Node {
  const target = type.schema.nodes[itemType(list)]!;
  const checked = target.name === "taskItem" ? attrs.checked : undefined;
  return target.create({ id: attrs.id, checked }, content);
}

/** Paragraphs and headings start an item, other blocks go into the one before. */
function asItems(list: string, blocks: Node[]): Node[] {
  const { schema } = blocks[0]!.type;
  const items: Node[][] = [];
  const result: Node[] = [];
  const finish = () => {
    for (const content of items.splice(0)) {
      result.push(schema.nodes[itemType(list)]!.create(null, content));
    }
  };
  for (const block of blocks) {
    if (isList(block)) {
      finish();
      for (const part of block.children) {
        if (isItem(part)) result.push(itemFor(list, part));
        else items.push([emptyParagraph(schema), part]);
      }
    } else if (isItem(block)) {
      finish();
      result.push(itemFor(list, block));
    } else if (isPlain(block)) items.push(blocksIn(block));
    else if (items.length > 0) items.at(-1)!.push(block);
    else items.push([emptyParagraph(schema), block]);
  }
  finish();
  return result;
}

/** The blocks as code, one line for each. Null when something in them has no text that says the same. */
function asCode(blocks: Node[]): Node[] | null {
  const { schema } = blocks[0]!.type;
  const lines: Node[][] = [];
  for (const block of blocks) {
    if (block.type.name === "table") {
      // A cell of a table is one line at most when its breaks are gone.
      if (!block.children.every((row) => row.children.every(isCell))) {
        return null;
      }
      for (const row of block.children) {
        const cells = row.children.map((cell) => inlineAsCode(cell, " "));
        if (cells.includes(null)) return null;
        lines.push(join(cells as Node[][], () => [schema.text("\t")]));
      }
    } else if (block.isTextblock) {
      const line = inlineAsCode(block, "\n");
      if (!line) return null;
      lines.push(line);
    } else {
      const inside = blocksIn(block);
      if (inside[0] === block) return null;
      const code = asCode(inside);
      if (!code) return null;
      lines.push([...code[0]!.children]);
    }
  }
  const text = join(lines, () => [schema.text("\n")]);
  return [schema.nodes.codeBlock!.create(null, Fragment.fromArray(text))];
}

function inlineAsCode(block: Node, lineBreak: string): Node[] | null {
  const { schema } = block.type;
  const result: Node[] = [];
  for (const node of block.children) {
    if (node.type.name === "hardBreak") result.push(schema.text(lineBreak));
    else if (!node.isText) return null;
    else {
      const marks = node.marks.filter(({ type }) => !MARKS.has(type.name));
      result.push(schema.text(node.text!, marks));
      const href = node.marks.find(({ type }) => type.name === "link")?.attrs
        .href as string | undefined;
      // Code has no links, so the address is written behind the text.
      if (href && href !== node.text) result.push(schema.text(` (${href})`));
    }
  }
  return result;
}

function asTable(blocks: Node[]): Node[] | null {
  if (!blocks.every(isPlain)) return null;
  const { tableHeader, tableCell, tableRow, table } =
    blocks[0]!.type.schema.nodes;
  const rows = blocks.map(({ content }, index) => {
    const cell = index === 0 ? tableHeader! : tableCell!;
    return tableRow!.create(null, [cell.create(null, content), cell.create()]);
  });
  if (rows.length === 1) {
    rows.push(
      tableRow!.create(null, [tableCell!.create(), tableCell!.create()]),
    );
  }
  return [table!.create(null, rows)];
}

function asDetails(blocks: Node[]): Node[] {
  const { schema } = blocks[0]!.type;
  const { details, detailsSummary, detailsContent } = schema.nodes;
  const [first, ...others] = blocks;
  // The title holds nothing but text.
  const isTitle =
    isPlain(first!) && detailsSummary!.validContent(first!.content);
  const rest = isTitle ? others : blocks;
  return [
    details!.create(null, [
      detailsSummary!.create(null, isTitle ? first!.content : null),
      detailsContent!.create(
        null,
        rest.length > 0 ? rest : emptyParagraph(schema),
      ),
    ]),
  ];
}

/**
 * The blocks as another type. Null when they are that already, or would lose something. Items come with the list they
 * stand in.
 */
export function turnInto(
  { type, attrs }: Target,
  blocks: Node[],
  list?: Node,
): Node[] | null {
  const [first] = blocks;
  const { schema } = first!.type;
  const isOne = blocks.length === 1;
  const inside = blocks.flatMap(blocksIn);
  const target = schema.nodes[type]!;
  const isSame = blocks.every(
    (block) =>
      block.type === target &&
      Object.entries(attrs ?? {}).every(([key, it]) => block.attrs[key] === it),
  );
  if (isSame) return null;
  const whole = list
    ? [list.type.create(null, blocks)]
    : isOne && isWrapper(first!)
      ? inside
      : blocks;
  switch (type) {
    case "paragraph":
      return inside.some((block, index) => block !== blocks[index])
        ? inside.map((block) =>
            block.type.name === "heading" ? blocksIn(block)[0]! : block,
          )
        : null;
    case "heading": {
      if (blocks.some((it) => it.type.name === "table")) return null;
      const head = (block: Node) =>
        isPlain(block)
          ? target.create({ ...block.attrs, ...attrs }, block.content)
          : block;
      const result = blocks.flatMap((block) => {
        const parts = isList(block) ? block.children : [block];
        return parts.flatMap((part) =>
          blocksIn(part).map((it, index) => (index === 0 ? head(it) : it)),
        );
      });
      return result.some((block, index) => block !== blocks[index])
        ? result
        : null;
    }
    case "bulletList":
    case "orderedList":
    case "taskList": {
      const from =
        isOne && !isList(first!) && !isItem(first!) ? inside : blocks;
      if (from.length === 0) return null;
      // Nothing in it could stand at the beginning of an item.
      if (!from.some((it) => isPlain(it) || isList(it) || isItem(it))) {
        return null;
      }
      return [target.create(attrs, asItems(type, from))];
    }
    case "blockquote":
      return [target.create(attrs, whole)];
    case "callout": {
      // Another kind of the same callout keeps its symbol, but takes the colour of the kind.
      const own =
        isOne && first!.type === target ? { ...first!.attrs, color: null } : {};
      return [target.create({ ...own, ...attrs }, whole)];
    }
    case "details":
      return asDetails(whole);
    case "columns": {
      const column = (content: Node[]) =>
        schema.nodes.column!.create(null, content);
      return [
        target.create(null, [column(whole), column([emptyParagraph(schema)])]),
      ];
    }
    case "codeBlock": {
      const code = asCode(blocks);
      return code && [target.create(attrs, code[0]!.content)];
    }
    case "table":
      return asTable(inside);
    default:
      return null;
  }
}

/**
 * Puts blocks in the place of others and says where they begin. Those that stand in a list divide it when they are no
 * items of it.
 */
export function replaceBlocks(
  tr: Transaction,
  { parent, start, end, startIndex, endIndex, $from, depth }: Blocks,
  blocks: Node[],
): number | null {
  // Where they do not fit, `replaceWith` would make them fit and drop the rest.
  const content = Fragment.from(blocks);
  if (parent.canReplace(startIndex, endIndex, content)) {
    tr.replaceWith(start, end, content);
    return start;
  }
  if (!isList(parent)) return null;
  const { attrs, children } = parent;
  const next = Number(attrs.start ?? 1) + endIndex;
  const before = children.slice(0, startIndex);
  const after = children.slice(endIndex);
  const isNumbered = parent.type.name === "orderedList";
  const parts = [
    ...(before.length > 0 ? [parent.type.create(attrs, before)] : []),
    ...blocks,
    ...(after.length > 0
      ? [parent.type.create(isNumbered ? { start: next } : null, after)]
      : []),
  ];
  const at = $from.before(depth);
  const index = $from.index(depth - 1);
  if (
    !$from.node(depth - 1).canReplace(index, index + 1, Fragment.from(parts))
  ) {
    return null;
  }
  tr.replaceWith(at, at + parent.nodeSize, parts);
  return at + (before.length > 0 ? parts[0]!.nodeSize : 0);
}

/** Text blocks with their place, from the beginning of the first node. */
export function textblocksIn(nodes: readonly Node[]): [Node, number][] {
  const found: [Node, number][] = [];
  let at = 0;
  for (const node of nodes) {
    const start = at;
    if (!node.isAtom) {
      if (node.isTextblock) found.push([node, start]);
      node.descendants((child, pos) => {
        if (child.isAtom || child.isInline) return false;
        if (child.isTextblock) found.push([child, start + 1 + pos]);
      });
    }
    at += node.nodeSize;
  }
  return found;
}

/** Keeps the selection in the text it was in, while the blocks around that text become others. */
function keepSelection(
  { selection: { anchor, head } }: Transaction,
  { start }: Blocks,
  old: Node[],
  now: Node[],
) {
  const before = textblocksIn(old);
  const after = textblocksIn(now);
  const place = (pos: number): number | null => {
    const index = before.findLastIndex(([, at]) => start + at < pos);
    const from = before[index];
    const to = after[Math.min(index, after.length - 1)];
    if (!from || !to) return null;
    const offset = Math.min(pos - start - from[1] - 1, from[0].content.size);
    return to[1] + 1 + Math.min(offset, to[0].content.size);
  };
  return (tr: Transaction, at: number) => {
    const [from, to] = [place(anchor), place(head)];
    if (from === null || to === null) return;
    tr.setSelection(TextSelection.create(tr.doc, at + from, at + to));
  };
}

/** Whether everything in these blocks may stand where it stands. */
export const areValid = (nodes: readonly Node[]): boolean => {
  try {
    for (const node of nodes) node.check();
    return true;
  } catch {
    return false;
  }
};

/** Whether there are such blocks here. The smaller schema has only some of them. */
export const hasBlock = ({ nodes }: Schema, { type }: Target): boolean =>
  nodes[type] !== undefined;

export const convertBlocks =
  (target: Target, find: FindBlocks = selectedBlocks): Change =>
  (tr) => {
    if (!hasBlock(tr.doc.type.schema, target)) return false;
    const blocks = find(tr);
    if (!blocks) return false;
    const old = nodesOf(blocks);
    const { parent } = blocks;
    const now = turnInto(target, old, isList(parent) ? parent : undefined);
    if (!now || now.length === 0 || !areValid(now)) return false;
    const { id } = old[0]!.attrs;
    // It is still the same block, unless something in it goes on with the ID.
    if (
      now.length === 1 &&
      id &&
      !JSON.stringify(now[0]!.toJSON()).includes(`"${id}"`)
    ) {
      now[0] = now[0]!.type.create({ ...now[0]!.attrs, id }, now[0]!.content);
    }
    const select = keepSelection(tr, blocks, old, now);
    const at = replaceBlocks(tr, blocks, now);
    if (at === null) return false;
    select(tr, at);
    return true;
  };
