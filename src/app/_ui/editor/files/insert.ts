/** Where the block of a file goes. */

import type { Node, NodeType } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { INLINE_CONTENT_TYPES } from "@/lib/files/rules";
import { isPlain } from "../block-range";
import { createBlockId } from "@/lib/pages/format/ids";

export function findBlock(doc: Node, id: string) {
  let found: { pos: number; node: Node } | undefined;
  doc.descendants((node, pos) => {
    if (node.attrs.id === id) found = { pos, node };
    return !found && !node.isTextblock;
  });
  return found;
}

/**
 * The files of one choice keep their order, however their uploads end: beside one that is there
 * already, otherwise at the position, behind the block it is in. `to` differs from `from` where an
 * empty paragraph gives way.
 */
export function placeFor(
  doc: Node,
  pos: number,
  type: NodeType,
  id: string,
  batch: readonly string[],
): { from: number; to: number } {
  const point = (at: number) => ({ from: at, to: at });
  const index = batch.indexOf(id);
  for (const before of batch.slice(0, index).reverse()) {
    const found = findBlock(doc, before);
    if (found) return point(found.pos + found.node.nodeSize);
  }
  for (const after of batch.slice(index + 1)) {
    const found = findBlock(doc, after);
    if (found) return point(found.pos);
  }

  const $pos = doc.resolve(Math.min(pos, doc.content.size));
  const fits = (at: number, replaced = 0) => {
    const $at = doc.resolve(at);
    const from = $at.index();
    return $at.parent.canReplaceWith(from, from + replaced, type);
  };
  const { parent, depth } = $pos;
  if (depth > 0 && isPlain(parent) && parent.childCount === 0) {
    const from = $pos.before();
    const to = $pos.after();
    // The last one stays, as a place to write on.
    const isLast = doc.resolve(to).nodeAfter === null;
    if (isLast && fits(from)) return point(from);
    if (!isLast && fits(from, 1)) return { from, to };
  }
  for (let level = depth; level > 0; level--) {
    const at = $pos.after(level);
    if (fits(at)) return point(at);
  }
  // Between blocks, or where nothing around takes it.
  return point(depth === 0 && fits($pos.pos) ? $pos.pos : doc.content.size);
}

/** A new block that names the file by its ID only. False when the schema has none. */
export function insertFile(
  tr: Transaction,
  pos: number,
  file: { id: string; contentType: string },
  id: string,
  batch: readonly string[] = [id],
): boolean {
  const { schema } = tr.doc.type;
  const type =
    schema.nodes[INLINE_CONTENT_TYPES.has(file.contentType) ? "image" : "file"];
  if (!type) return false;
  insertObject(tr, pos, type.create({ id, file: file.id }), batch);
  return true;
}

/** Puts a block without content of its own at the position, with a place to write on behind it. */
export function insertObject(
  tr: Transaction,
  pos: number,
  node: Node,
  batch: readonly string[] = [],
): void {
  const { from, to } = placeFor(tr.doc, pos, node.type, node.attrs.id, batch);
  tr.replaceWith(from, to, node);
  addRoomBehind(tr, from + node.nodeSize);
}

/** At the end of the page an empty paragraph to write on. Gives its ID where one was needed. */
export function addRoomBehind(tr: Transaction, pos: number): string | null {
  const $end = tr.doc.resolve(pos);
  if ($end.depth > 0 || $end.nodeAfter) return null;
  const id = createBlockId();
  tr.insert(pos, tr.doc.type.schema.nodes.paragraph!.create({ id }));
  return id;
}
