/** The three forms of a link: card, chip and plain link. */

import type { Node, Schema } from "@tiptap/pm/model";
import {
  NodeSelection,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import { parseOwnAddress, type OwnTarget } from "@/lib/links/address";
import { createBlockId } from "@/lib/pages/format/ids";
import type { Change } from "../change";
import { linkAt } from "../marks";
import { shortIdAt } from "../short-ids";
import { freshLink, LINK_ACTION, linkContext } from "./context";

export type Form = "card" | "chip" | "link";

export type FoundLink = {
  /** A short id is text, whose link only leads to the task. */
  form: Form | "shortId";
  from: number;
  to: number;
  /** A target of this instance, or the address of a foreign one. */
  own?: OwnTarget;
  href?: string;
  /** Written over the foreign address. */
  title?: string;
  /** Of a plain link. */
  text?: string;
  /** Of the card. */
  id?: string;
};

const ownAddress = (href: string) =>
  parseOwnAddress(href, new URL(location.origin));

const isWeb = (href: string) => /^https?:/i.test(href);

function nodeLink(node: Node, from: number): FoundLink | null {
  const name = node.type.name;
  if (!["weblink", "reference", "bookmark"].includes(name)) return null;
  const { kind, target, href, title, id } = node.attrs;
  const own = target ? { kind, id: target } : undefined;
  if (!own && !href) return null;
  return {
    form: name === "bookmark" ? "card" : "chip",
    from,
    to: from + node.nodeSize,
    ...(own ? { own } : { href, ...(title && { title }) }),
    ...(name === "bookmark" && { id }),
  };
}

/** The selected chip or card, the chip just pasted, or the link or short id the cursor is in. */
export function linkTargetAt(state: EditorState): FoundLink | null {
  const { selection, doc } = state;
  if (selection instanceof NodeSelection) {
    return nodeLink(selection.node, selection.from);
  }
  if (!selection.empty) return null;
  const fresh = freshLink.getState(state);
  const node = fresh == null ? null : doc.nodeAt(fresh);
  if (node && selection.from === fresh! + node.nodeSize) {
    return nodeLink(node, fresh!);
  }
  const link = linkAt(state);
  if (link) {
    const text = doc.textBetween(link.from, link.to);
    return { form: "link", ...link, text };
  }
  const shortId = shortIdAt(state);
  return shortId && { form: "shortId", ...shortId };
}

/** The absolute address. None for a target the reader does not see. */
export function addressOf(schema: Schema, found: FoundLink) {
  if (found.href) return new URL(found.href, location.origin).href;
  const { kind, id } = found.own!;
  const titles = linkContext(schema)?.titles;
  const path =
    titles?.href(kind, id) ??
    (kind === "file"
      ? (titles?.fileUrl(id) ?? `/api/v1/files/${id}/content`)
      : undefined);
  return path && new URL(path, location.origin).href;
}

function select(tr: Transaction, pos: number) {
  tr.setSelection(NodeSelection.create(tr.doc, pos));
}

/** The card behind the block the link stands in, or in its place when nothing else is left of it. */
function placeCard(tr: Transaction, from: number, card: Node): boolean {
  const $at = tr.doc.resolve(from);
  const { depth, parent } = $at;
  if (depth === 0 || !parent.isTextblock) return false;
  const container = $at.node(depth - 1);
  const index = $at.index(depth - 1);
  const isBlank = parent.type.name === "paragraph" && parent.childCount === 0;
  if (isBlank && container.canReplaceWith(index, index + 1, card.type)) {
    const pos = $at.before(depth);
    tr.replaceWith(pos, $at.after(depth), card);
    select(tr, pos);
    return true;
  }
  if (!container.canReplaceWith(index + 1, index + 1, card.type)) return false;
  const pos = $at.after(depth);
  tr.insert(pos, card);
  select(tr, pos);
  return true;
}

/** Shows the link in another form without losing any of its text. */
export const toForm =
  (found: FoundLink, form: Form): Change =>
  (tr) => {
    const { schema } = tr.doc.type;
    const { from, to } = found;
    if (form === found.form) return false;
    const isLink = found.form === "link";
    const own = found.own ?? (isLink ? ownAddress(found.href!) : null);
    const href = own ? undefined : found.href;

    if (form === "link") {
      const address = addressOf(schema, found);
      if (!address) return false;
      const mark = schema.marks.link!.create({ href: address });
      // Never a title of an own target: others may not see it.
      const text = schema.text(found.title ?? address, [mark]);
      if (found.form === "chip") {
        tr.replaceWith(from, to, text);
        tr.setSelection(TextSelection.create(tr.doc, from + 1));
      } else {
        const paragraph = schema.nodes.paragraph!;
        tr.replaceWith(from, to, paragraph.create({ id: found.id }, text));
        tr.setSelection(TextSelection.create(tr.doc, from + 2));
      }
      return true;
    }

    if (!own && !isWeb(href!)) return false;
    const type = schema.nodes[form === "card" ? "bookmark" : "weblink"];
    const chipType = own ? schema.nodes.reference : schema.nodes.weblink;
    if (!type || !chipType) return false;
    // Text of its own stays: as the title of a foreign address, else as it stands.
    const isCustom = isLink && found.text !== found.href;
    const title = isLink ? (isCustom ? found.text : null) : found.title;
    const attrs = own
      ? { kind: own.kind, target: own.id }
      : { href, title: title ?? null };
    const keepsText = isCustom && own !== null;
    if (keepsText) tr.removeMark(from, to, schema.marks.link);

    if (form === "chip") {
      const chip = chipType.create(attrs);
      if (found.form === "card") {
        const paragraph = schema.nodes.paragraph!;
        tr.replaceWith(from, to, paragraph.create({ id: found.id }, chip));
        select(tr, from + 1);
      } else if (keepsText) {
        tr.insert(to, [schema.text(" "), chip]);
        select(tr, to + 1);
      } else {
        const $from = tr.doc.resolve(from);
        const index = $from.index();
        if (!$from.parent.canReplaceWith(index, index, chipType)) return false;
        tr.replaceWith(from, to, chip);
        select(tr, from);
      }
    } else {
      if (!keepsText) tr.delete(from, to);
      const card = type.create({ id: createBlockId(), ...attrs });
      if (!placeCard(tr, from, card)) return false;
    }
    if (href) tr.setMeta(LINK_ACTION, { fetch: href });
    return true;
  };
