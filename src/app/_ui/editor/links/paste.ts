/** A single pasted address becomes a chip. The first undo gives the address back, the second takes it away. */

import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { parseOwnAddress } from "@/lib/links/address";
import { MARKS } from "@/lib/pages/format/schema";
import { applyChange, asStep } from "../change";
import { canHaveMarks, setLink } from "../marks";
import type { PageTitles } from "../titles";
import { freshLink, LINK_ACTION } from "./context";

function isAddress(value: string): boolean {
  if (!/^https?:\/\/\S+$/i.test(value) || !URL.canParse(value)) return false;
  return MARKS.get("link")!.attrs!.href!(value);
}

/** The address when the clipboard holds nothing but one, as text or as a link that shows it. */
export function singleAddress(data: DataTransfer | null): string | null {
  if (!data) return null;
  let text = data.getData("text/plain").trim();
  const html = data.getData("text/html");
  if (html) {
    const { body } = new DOMParser().parseFromString(html, "text/html");
    const links = body.querySelectorAll("a[href]");
    if (links.length > 1 || body.querySelector("img, table")) return null;
    text = body.textContent!.trim();
    const [link] = links;
    if (link) {
      const href = link.getAttribute("href")!;
      const isSame =
        link.textContent!.trim() === text &&
        isAddress(text) &&
        URL.canParse(href) &&
        new URL(href).href === new URL(text).href;
      if (!isSame) return null;
    }
  }
  return isAddress(text) ? text : null;
}

/** Where the address stands, the nearest to where it was written. */
function placeOf(doc: Node, text: string, near: number): number | null {
  let best: number | null = null;
  doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (let at = node.text!.indexOf(text); at >= 0;) {
      const found = pos + at;
      if (best === null || Math.abs(found - near) < Math.abs(best - near)) {
        best = found;
      }
      at = node.text!.indexOf(text, at + 1);
    }
  });
  return best;
}

/** False: nothing was done, and the address is pasted like any other text. */
export function pasteAddress(
  view: EditorView,
  href: string,
  titles: PageTitles,
): boolean {
  const { state } = view;
  const { selection, schema } = state;
  if (!view.editable) return false;
  if (!selection.empty) {
    // Selected text becomes the link.
    return (
      selection instanceof TextSelection &&
      canHaveMarks(state) &&
      applyChange(view, setLink(href))
    );
  }
  const { $from, from } = selection;
  const { parent } = $from;
  if (parent.type.spec.code) return false;
  if ($from.marks().some((it) => it.type.name === "code")) return false;
  const own = parseOwnAddress(href, new URL(location.origin));
  const type = schema.nodes[own ? "reference" : "weblink"];
  const index = $from.index();
  if (!type || !parent.canReplaceWith(index, index, type)) return false;

  view.dispatch(
    asStep(state.tr.insertText(href))
      .scrollIntoView()
      .setMeta("paste", true)
      .setMeta("uiEvent", "paste"),
  );
  // Refused by a limit, which says so itself.
  if (view.state.doc === state.doc) return true;

  const convert = () => {
    if (view.isDestroyed || !view.editable) return;
    const at = placeOf(view.state.doc, href, from);
    if (at === null) return;
    // The service refuses a reference to what the author does not see: it stays a plain link.
    if (own && typeof titles.title(own.kind, own.id) !== "string") {
      const mark = schema.marks.link!.create({ href });
      view.dispatch(asStep(view.state.tr.addMark(at, at + href.length, mark)));
      return;
    }
    const node = type.create(
      own ? { kind: own.kind, target: own.id } : { href },
    );
    const tr = view.state.tr.replaceWith(at, at + href.length, node);
    if (!own) tr.setMeta(LINK_ACTION, { fetch: href });
    view.dispatch(asStep(tr).setMeta(freshLink, at));
  };
  const waiting = own && titles.find([own]);
  if (waiting) void waiting.then(convert);
  else convert();
  return true;
}
