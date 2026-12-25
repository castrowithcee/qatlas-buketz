/** What is dragged from the frame of the app onto the page and put between two of its blocks. */

import type { Node } from "@tiptap/pm/model";
import { Selection, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { standsFor } from "@/lib/pages/embed-blocks";
import {
  EMBEDDABLE,
  type EmbedKind,
  type EmbedObject,
} from "@/lib/pages/embeddable";
import { createBlockId } from "@/lib/pages/format/ids";
import type { UnknownNode } from "@/lib/pages/format/types";
import type { BlockPlace, OpenPageTarget } from "../embed/open-page";
import { placeBetween } from "./block-places";
import { blocksBetween, isPlain, removeBlocks } from "./block-range";
import { applyChange, asStep } from "./change";
import { addRoomBehind, findBlock } from "./files/insert";

const canStand = (doc: Node, pos: number, kind: EmbedKind) => {
  const type = doc.type.schema.nodes[EMBEDDABLE[kind].block({ id: "" }).type];
  const $pos = doc.resolve(pos);
  const index = $pos.index();
  return type !== undefined && $pos.parent.canReplaceWith(index, index, type);
};

export const locateDrop: (
  view: EditorView,
  ...args: Parameters<OpenPageTarget["locate"]>
) => ReturnType<OpenPageTarget["locate"]> = (view, kind, point) => {
  if (!view.editable) return null;
  const { doc } = view.state;
  const found = placeBetween(view, point, (pos) => canStand(doc, pos, kind));
  if (!found) return null;
  const { nodeBefore, nodeAfter } = doc.resolve(found.pos);
  const [beside, other] = found.isBefore
    ? [nodeAfter, nodeBefore]
    : [nodeBefore, nodeAfter];
  const block = beside?.attrs.id as string | null | undefined;
  if (!block) return null;
  const place: BlockPlace = {
    block,
    side: found.isBefore ? "before" : "after",
    other: (other?.attrs.id as string | null | undefined) ?? null,
  };
  return { mark: found.mark, place };
};

/** Where the place is now. */
function positionOf(doc: Node, { block, side, other }: BlockPlace) {
  const beside = findBlock(doc, block);
  const isBefore = side === "before";
  if (beside) return isBefore ? beside.pos : beside.pos + beside.node.nodeSize;
  const across = other === null ? undefined : findBlock(doc, other);
  if (!across) return null;
  return isBefore ? across.pos + across.node.nodeSize : across.pos;
}

/** Between the blocks and never in the place of one. The focus stays where it is. */
export function insertDrop(
  view: EditorView,
  object: Parameters<OpenPageTarget["insert"]>[0],
  place: BlockPlace,
): ReturnType<OpenPageTarget["insert"]> {
  const { doc, schema } = view.state;
  const pos = positionOf(doc, place);
  if (pos === null || !view.editable || !canStand(doc, pos, object.kind)) {
    return "gone";
  }
  const id = createBlockId();
  const block: UnknownNode = EMBEDDABLE[object.kind].block(object);
  const node = schema.nodeFromJSON({ ...block, attrs: { ...block.attrs, id } });
  const blocks = [id];
  const isDone = applyChange(view, (tr) => {
    tr.insert(pos, node);
    const behind = pos + node.nodeSize;
    // In a line one can go on behind it.
    const end = node.isTextblock ? null : addRoomBehind(tr, behind);
    if (end) blocks.push(end);
    tr.setSelection(Selection.near(tr.doc.resolve(behind)));
    return true;
  });
  // A limit refuses it without an answer, and says so itself.
  return isDone && view.state.doc !== doc ? blocks : "refused";
}

/** Takes back what insertDrop or the server put there for the object, and nothing else. */
export function takeBackDrop(
  view: EditorView,
  { kind, id }: EmbedObject,
  [block, end]: string[],
): ReturnType<OpenPageTarget["takeBack"]> {
  const { state } = view;
  const found = findBlock(state.doc, block!);
  if (!found || !view.editable) return "gone";
  const json = found.node.toJSON() as UnknownNode;
  const what = standsFor(json, { kind, id: id.toLowerCase() });
  if (what !== "alone") return what;
  const { pos, node } = found;
  const tr = asStep(state.tr);
  removeBlocks(tr, blocksBetween(tr.doc, pos, pos + node.nodeSize));
  removeEnd(tr, end);
  // Without a jump to the cursor.
  view.dispatch(tr);
  return "taken";
}

/** The paragraph that came along, while it is the empty end of the page. */
function removeEnd(tr: Transaction, id: string | undefined) {
  const { lastChild: last, childCount, content } = tr.doc;
  if (
    id !== undefined &&
    childCount > 1 &&
    last!.attrs.id === id &&
    isPlain(last!) &&
    last!.childCount === 0
  ) {
    tr.delete(content.size - last!.nodeSize, content.size);
  }
}
