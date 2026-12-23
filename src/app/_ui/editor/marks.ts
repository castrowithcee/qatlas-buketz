/**
 * Marks of text. y-tiptap keeps them for text only, so on everything else among text, such as a reference, they stand
 * in an attribute.
 */

import type { Mark, Node } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { MARKS_ATTRIBUTE } from "@/lib/pages/collab/shape";
import { MARK_ORDER } from "@/lib/pages/format/canonical";
import { NODES } from "@/lib/pages/format/schema";
import type { PaletteColor, UnknownMark } from "@/lib/pages/format/types";
import { isAllowedUrl } from "@/lib/pages/format/url";
import { isCell, isPlain, type Place } from "./block-range";
import type { Change } from "./change";

export type MarkName = "bold" | "italic" | "strike" | "code" | "underline";
type Attrs = Record<string, unknown>;

/** Text and the objects in it that can have marks. */
type Piece = { node: Node; from: number; to: number };

const present = (attrs: Attrs) =>
  Object.fromEntries(Object.entries(attrs).filter(([, it]) => it !== null));

/** Pieces of a range outside of code. Of a piece that is only partly in it, that part. */
function piecesIn(doc: Node, from: number, to: number): Piece[] {
  const pieces: Piece[] = [];
  doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline) return !node.isAtom && !node.type.spec.code;
    const isKnown = NODES.has(node.type.name);
    if (node.isText || (isKnown && parent?.type.name !== "detailsSummary")) {
      pieces.push({
        node,
        from: Math.max(from, pos),
        to: Math.min(to, pos + node.nodeSize),
      });
    }
    return false;
  });
  return pieces;
}

const marksOf = (node: Node): { type: string; attrs: Attrs }[] => {
  if (node.isText) {
    return node.marks.map(({ type, attrs }) => ({
      type: type.name,
      attrs: present(attrs),
    }));
  }
  const marks: unknown = node.attrs[MARKS_ATTRIBUTE];
  return Array.isArray(marks)
    ? (marks as UnknownMark[]).map(({ type, attrs = {} }) => ({ type, attrs }))
    : [];
};

const markOf = (node: Node, name: string): Attrs | null =>
  marksOf(node).find(({ type }) => type === name)?.attrs ?? null;

const order = (name: string) => {
  const at = MARK_ORDER.indexOf(name);
  return at < 0 ? MARK_ORDER.length : at;
};

/** Gives a piece this mark instead of the one with that name it has. `null` takes it away. */
function setOn(
  tr: Transaction,
  { node, from, to }: Piece,
  name: string,
  attrs: Attrs | null,
) {
  const type = tr.doc.type.schema.marks[name]!;
  if (node.isText) {
    if (attrs) tr.addMark(from, to, type.create(attrs));
    else tr.removeMark(from, to, type);
    return;
  }
  const current: unknown = node.attrs[MARKS_ATTRIBUTE];
  const others = (Array.isArray(current) ? current : []) as UnknownMark[];
  const next = [
    ...others.filter((it) => it.type !== name),
    ...(attrs
      ? [{ type: name, ...(Object.keys(attrs).length > 0 && { attrs }) }]
      : []),
  ].toSorted((a, b) => order(a.type) - order(b.type));
  tr.setNodeAttribute(from, MARKS_ATTRIBUTE, next.length > 0 ? next : null);
}

export const setMarkBetween = (
  tr: Transaction,
  from: number,
  to: number,
  name: string,
  attrs: Attrs | null = {},
) => {
  for (const piece of piecesIn(tr.doc, from, to)) {
    setOn(tr, piece, name, attrs);
  }
};

/** What would be written at the cursor. */
const marksAtCursor = ({ storedMarks, selection: { $from } }: MarkPlace) =>
  storedMarks ?? $from.marks();

type MarkPlace = Place & { storedMarks?: readonly Mark[] | null };

/** The attributes of a mark that all of the selection has, `null` when a part of it has not or has others. */
export function markIn(place: MarkPlace, name: string): Attrs | null {
  const { doc, selection } = place;
  if (selection.empty) {
    const mark = marksAtCursor(place).find(({ type }) => type.name === name);
    return mark ? present(mark.attrs) : null;
  }
  const [first, ...others] = piecesIn(doc, selection.from, selection.to).map(
    ({ node }) => markOf(node, name),
  );
  const isSame = (it: Attrs | null) =>
    it && JSON.stringify(it) === JSON.stringify(first);
  return first && others.every(isSame) ? first : null;
}

/** One attribute of the colour that all of the selection has. */
export function colorIn(
  place: MarkPlace,
  part: "text" | "background",
): unknown {
  const { doc, selection } = place;
  const values = selection.empty
    ? [marksAtCursor(place).find((it) => it.type.name === "color")?.attrs[part]]
    : piecesIn(doc, selection.from, selection.to).map(
        ({ node }) => markOf(node, "color")?.[part],
      );
  const [first = null] = values;
  return values.every((it) => (it ?? null) === first) ? first : undefined;
}

/** Whether text at the selection can have marks at all. */
export const canHaveMarks = ({ doc, selection }: Place): boolean =>
  selection.empty
    ? selection.$from.parent.inlineContent &&
      !selection.$from.parent.type.spec.code
    : selection instanceof TextSelection &&
      piecesIn(doc, selection.from, selection.to).length > 0;

function toggleStored(tr: Transaction, name: string, attrs: Attrs | null) {
  const type = tr.doc.type.schema.marks[name]!;
  tr.setStoredMarks(
    attrs
      ? type.create(attrs).addToSet(marksAtCursor(tr))
      : type.removeFromSet(marksAtCursor(tr)),
  );
}

export const toggleMark =
  (name: MarkName): Change =>
  (tr) => {
    if (!canHaveMarks(tr)) return false;
    const attrs = markIn(tr, name) ? null : {};
    const { from, to, empty } = tr.selection;
    if (empty) toggleStored(tr, name, attrs);
    else setMarkBetween(tr, from, to, name, attrs);
    return true;
  };

/** Colour of the text or behind it. The other one stays. */
export const setTextColor =
  (part: "text" | "background", value: PaletteColor | null): Change =>
  (tr) => {
    if (!canHaveMarks(tr)) return false;
    const next = (attrs: Attrs | null | undefined) => {
      const colors = present({ ...attrs, [part]: value });
      return Object.keys(colors).length > 0 ? colors : null;
    };
    const { from, to, empty } = tr.selection;
    if (empty) {
      const mark = marksAtCursor(tr).find((it) => it.type.name === "color");
      toggleStored(tr, "color", next(mark?.attrs));
    } else {
      for (const piece of piecesIn(tr.doc, from, to)) {
        setOn(tr, piece, "color", next(markOf(piece.node, "color")));
      }
    }
    return true;
  };

/** The link the cursor stands in, as far as it goes. */
export function linkAt({
  selection: { $from, empty },
}: Place): { from: number; to: number; href: string } | null {
  if (!empty) return null;
  const { parent } = $from;
  const href = (node: Node | null) =>
    node && (markOf(node, "link")?.href as string | undefined);
  const index = $from.index();
  const [at, own] =
    [index, index - 1]
      .map((it) => [it, href(parent.maybeChild(it))] as const)
      .find(([, it]) => it) ?? [];
  if (at === undefined || !own) return null;
  let first = at;
  let last = at;
  while (href(parent.maybeChild(first - 1)) === own) first--;
  while (href(parent.maybeChild(last + 1)) === own) last++;
  return {
    from: $from.posAtIndex(first),
    to: $from.posAtIndex(last + 1),
    href: own,
  };
}

/** The address of the link at the selection. */
export const linkIn = (place: MarkPlace): string | null =>
  linkAt(place)?.href ??
  (place.selection.empty
    ? null
    : ((markIn(place, "link")?.href as string | undefined) ?? null));

/** What somebody means who writes an address without `https://`. Null when no link can lead there. */
export function toAddress(input: string): string | null {
  const text = input.trim();
  if (isAllowedUrl(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(text)) return null;
  const guess = /^[^\s/@]+@[^\s/@]+\.[^\s/@]+$/.test(text)
    ? `mailto:${text}`
    : /^[^\s/.]+(\.[^\s/.]+)+([/:?#]\S*)?$/.test(text)
      ? `https://${text}`
      : null;
  return isAllowedUrl(guess) ? guess : null;
}

/** Makes the selection a link, or the link at the cursor another one. Without either the address is written. */
export const setLink =
  (href: string | null): Change =>
  (tr) => {
    if (!canHaveMarks(tr) || (href !== null && !isAllowedUrl(href))) {
      return false;
    }
    const { from, to, empty } = tr.selection;
    const at = empty ? linkAt(tr) : { from, to };
    if (at) {
      setMarkBetween(
        tr,
        at.from,
        at.to,
        "link",
        href === null ? null : { href },
      );
      return true;
    }
    if (href === null) return false;
    const { schema } = tr.doc.type;
    const link = schema.marks.link!.create({ href });
    const marks = link.addToSet(marksAtCursor(tr));
    tr.insert(from, schema.text(href, marks));
    tr.setSelection(TextSelection.create(tr.doc, from + href.length));
    return true;
  };

/** Alignment of the paragraphs, headings and cells of the selection. */
export const alignText =
  (align: "center" | "right" | null): Change =>
  (tr) => {
    const { from, to } = tr.selection;
    let isFound = false;
    tr.doc.nodesBetween(from, to, (node, pos) => {
      if (isPlain(node) || isCell(node)) {
        tr.setNodeAttribute(pos, "align", align);
        isFound = true;
      }
      return !node.isAtom && !node.isTextblock;
    });
    return isFound;
  };

export function alignIn({ doc, selection: { from, to } }: Place): unknown {
  const values = new Set<unknown>();
  doc.nodesBetween(from, to, (node) => {
    if (isPlain(node) || isCell(node)) values.add(node.attrs.align);
    return !node.isAtom && !node.isTextblock;
  });
  return values.size === 1 ? [...values][0] : undefined;
}
