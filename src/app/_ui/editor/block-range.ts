import { NodeRange, type Node, type ResolvedPos } from "@tiptap/pm/model";
import type { Selection, Transaction } from "@tiptap/pm/state";
import { NODES } from "@/lib/pages/format/schema";
import { CALLOUT_LABELS } from "@/lib/pages/format/types";

/** Neighbouring blocks, or items of one list, that an action works on. */
export type Blocks = NodeRange;
export type Place = { doc: Node; selection: Selection };
export type FindBlocks = (place: Place) => Blocks | null;

const LISTS = ["bulletList", "orderedList", "taskList"];
export const isList = ({ type }: Node) => LISTS.includes(type.name);
export const isItem = ({ type }: Node) => /^(list|task)Item$/.test(type.name);
export const isCell = ({ type }: Node) =>
  /^table(Header|Cell)$/.test(type.name);
/** A block of text that can have a colour and an alignment. */
export const isPlain = ({ type }: Node) =>
  type.name === "paragraph" || type.name === "heading";

/** Whether blocks can be moved in and out of a node, one by one. */
function holdsBlocks(node: Node): boolean {
  if (node.type.name === "doc" || isList(node)) return true;
  const content = NODES.get(node.type.name)?.content;
  return content === "blocks" || content === "item";
}

export const nodesOf = ({ parent, startIndex, endIndex }: Blocks): Node[] =>
  parent.children.slice(startIndex, endIndex);

/** The first paragraph of an item stands for the item, and all items of a list for the list. */
function blocksFrom(
  $from: ResolvedPos,
  $to: ResolvedPos,
  from: number,
): Blocks | null {
  for (let depth = from; depth >= 0; depth--) {
    const node = $from.node(depth);
    if (!holdsBlocks(node) || node.childCount === 0) continue;
    const range = new NodeRange($from, $to, depth);
    if (isItem(node) && range.startIndex === 0) continue;
    if (isList(node) && range.endIndex - range.startIndex === node.childCount) {
      continue;
    }
    if (range.startIndex < range.endIndex) return range;
  }
  return null;
}

export const selectedBlocks: FindBlocks = ({ selection: { $from, $to } }) =>
  blocksFrom($from, $to, $from.sharedDepth($to.pos));

/** The block that these blocks stand in, such as the callout around a paragraph. */
export const blocksAround = ({ $from, depth }: Blocks): Blocks | null =>
  blocksFrom($from, $from, depth - 1);

/** The selected blocks, or with a level the blocks around them. */
export const blocksAt =
  (level: number): FindBlocks =>
  (place) => {
    let blocks = selectedBlocks(place);
    for (let up = 0; up < level && blocks; up++) blocks = blocksAround(blocks);
    return blocks;
  };

export const blocksBetween = (doc: Node, from: number, to: number): Blocks =>
  new NodeRange(doc.resolve(from), doc.resolve(to), doc.resolve(from).depth);

/**
 * Takes blocks out of the page. A list goes with its last item, every other block around them stays with an empty
 * paragraph.
 */
export function removeBlocks(tr: Transaction, blocks: Blocks): void {
  const { parent, start, end, depth, $from } = blocks;
  if (nodesOf(blocks).length < parent.childCount) tr.delete(start, end);
  else if (isList(parent)) {
    const at = $from.before(depth);
    removeBlocks(tr, blocksBetween(tr.doc, at, at + parent.nodeSize));
  } else {
    tr.replaceWith(start, end, tr.doc.type.schema.nodes.paragraph!.create());
  }
}

const NAMES: Record<string, string> = {
  paragraph: "Absatz",
  bulletList: "Aufzählung",
  orderedList: "Nummerierte Liste",
  taskList: "Checkliste",
  listItem: "Listeneintrag",
  taskItem: "Eintrag der Checkliste",
  blockquote: "Zitat",
  codeBlock: "Code",
  table: "Tabelle",
  horizontalRule: "Trenner",
  details: "Aufklappbarer Abschnitt",
  columns: "Spalten",
  image: "Bild",
  file: "Datei",
  base: "Base",
  app: "App",
  board: "Board",
  form: "Formular",
  button: "Knopf",
  bookmark: "Verweis",
};

/** What the blocks are called in a menu. */
export function nameOfBlocks(blocks: Blocks): string {
  const nodes = nodesOf(blocks);
  if (nodes.length > 1) return `${nodes.length} Bausteine`;
  const { type, attrs } = nodes[0]!;
  if (type.name === "heading") return `Überschrift ${attrs.level}`;
  if (type.name === "callout") {
    const label = CALLOUT_LABELS[attrs.kind as keyof typeof CALLOUT_LABELS];
    return label ?? "Hinweis";
  }
  return NAMES[type.name] ?? "Unbekannter Baustein";
}
