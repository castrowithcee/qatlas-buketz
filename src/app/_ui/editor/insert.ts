import { NodeRange, type Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import {
  blocksBetween,
  isItem,
  isList,
  isPlain,
  selectedBlocks,
} from "./block-range";
import type { Change } from "./change";
import {
  emptyParagraph,
  hasBlock,
  itemType,
  replaceBlocks,
  textblocksIn,
  turnInto,
  type Target,
} from "./convert";

/** With one of them at the end of a page there would be no place left to write on. */
const NEEDS_END = ["codeBlock", "table", "details", "columns"];

/** Puts the cursor where writing goes on, and makes such a place where there is none. */
function goInto(tr: Transaction, at: number, block: Node) {
  const { schema } = block.type;
  const end = at + block.nodeSize;
  const $end = tr.doc.resolve(end);
  const next = $end.nodeAfter;
  const isEnd = $end.depth === 0 && !next;
  const [first] = textblocksIn([block]);
  const isUseful = next && isPlain(next);
  if (first ? isEnd && NEEDS_END.includes(block.type.name) : !isUseful) {
    tr.insert(end, emptyParagraph(schema));
  }
  const pos = first ? at + first[1] + 1 : end + 1;
  tr.setSelection(TextSelection.create(tr.doc, pos));
}

/** A new block at the cursor: in the place of an empty paragraph, otherwise behind the block. */
export const insertBlock =
  (target: Target): Change =>
  (tr) => {
    const { schema } = tr.doc.type;
    if (!hasBlock(schema, target)) return false;
    const paragraph = emptyParagraph(schema);
    const block =
      target.type === "paragraph"
        ? paragraph
        : target.type === "horizontalRule"
          ? schema.nodes.horizontalRule!.create()
          : turnInto(target, [paragraph])![0]!;
    const { $from, empty } = tr.selection;
    const blocks = selectedBlocks(tr);
    if (!blocks) return false;
    const { parent, depth } = $from;
    const around = depth > 0 ? $from.node(-1) : null;
    const inItem = around && isItem(around) && $from.index(-1) === 0;

    if (empty && isPlain(parent) && parent.childCount === 0) {
      if (inItem && around.childCount === 1) {
        const list = $from.node(-2);
        if (list.type === block.type) return true;
        const at = replaceBlocks(tr, new NodeRange($from, $from, depth - 2), [
          block,
        ]);
        if (at !== null) goInto(tr, at, block);
        return at !== null;
      }
      if (!inItem) {
        if (block.type === parent.type && !isHeading(target)) return true;
        const range = blocksBetween(tr.doc, $from.before(), $from.after());
        const at = replaceBlocks(tr, range, [block]);
        if (at !== null) goInto(tr, at, block);
        return at !== null;
      }
    }

    // In an item it goes behind the text, below the same bullet.
    const at = inItem
      ? $from.after()
      : isList(blocks.parent)
        ? blocks.$from.after(blocks.depth)
        : blocks.end;
    const $at = tr.doc.resolve(at);
    if (!$at.parent.canReplaceWith($at.index(), $at.index(), block.type)) {
      return false;
    }
    tr.insert(at, block);
    goInto(tr, at, block);
    return true;
  };

const isHeading = ({ type }: Target) => type === "heading";

/** Makes only the item at the cursor one of another list, such as for `[ ] ` in a bullet list. */
export const convertItem =
  (list: string): Change =>
  (tr) => {
    const { $from } = tr.selection;
    if ($from.depth < 3 || !isItem($from.node(-1)) || $from.index(-1) !== 0) {
      return false;
    }
    const item = $from.node(-1);
    if (
      item.type.name === itemType(list) &&
      $from.node(-2).type.name === list
    ) {
      return false;
    }
    const now = turnInto({ type: list }, [item]);
    const range = new NodeRange($from, $from, $from.depth - 2);
    const offset = $from.pos - $from.before(-1);
    const at = now && replaceBlocks(tr, range, now);
    if (at === null) return false;
    tr.setSelection(TextSelection.create(tr.doc, at + 1 + offset));
    return true;
  };
