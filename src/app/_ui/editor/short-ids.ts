/** Shows a short id in the text as the link that a reader gets. Decorations only: the page keeps the text. */

import { Extension } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import {
  findShortIds,
  MAX_SHORT_IDS,
  shortIdLink,
} from "@/lib/pages/format/short-ids";
import type { PageTitles } from "./titles";

type Shown = {
  links: DecorationSet;
  /** Whether the author has written since the cursor was last moved. */
  isWriting: boolean;
};
const key = new PluginKey<Shown>("shortIds");

/** Without a break in writing nobody is asked about an id that is not finished yet. */
const WRITING_MS = 400;
/** ProseMirror ends a composition a moment after the browser does. */
const COMPOSED_MS = 100;

type Place = { id: string; from: number; to: number };
/** A changed block is another node, so only what was written in is read again. */
const read = new WeakMap<Node, Place[]>();

/** In the content of a block. */
function placesIn(block: Node): Place[] {
  let places = read.get(block);
  if (!places) {
    const starts: number[] = [];
    const runs = block.children.map((node, index) => {
      starts.push(
        index === 0 ? 0 : starts.at(-1)! + block.child(index - 1).nodeSize,
      );
      return node.isText
        ? {
            text: node.text!,
            isPlain: !node.marks.some(({ type }) =>
              ["code", "link"].includes(type.name),
            ),
          }
        : { text: " ", isPlain: false };
    });
    places = findShortIds(runs).map(({ id, run, from, to }) => ({
      id,
      from: starts[run]! + from,
      to: starts[run]! + to,
    }));
    read.set(block, places);
  }
  return places;
}

function forEachPlace(doc: Node, visit: (place: Place) => void) {
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    for (const { id, from, to } of placesIn(node)) {
      visit({ id, from: pos + 1 + from, to: pos + 1 + to });
    }
    return false;
  });
}

function draw(doc: Node, titles: PageTitles): DecorationSet {
  const links: Decoration[] = [];
  forEachPlace(doc, ({ id, from, to }) => {
    const link = shortIdLink(titles.shortId(id));
    if (!link) return;
    // Grows with what is composed at its edge, so that the element stays until that ends.
    const spec = { inclusiveStart: true, inclusiveEnd: true, href: link.href };
    const { title, ...rest } = link;
    const shown = {
      nodeName: "a",
      ...rest,
      ...(title && { "data-tip": title, "aria-description": title }),
    };
    links.push(Decoration.inline(from, to, shown, spec));
  });
  return DecorationSet.create(doc, links);
}

/** The link that the cursor stands in or beside, unless it only got there by writing. */
export function shortIdAt(
  state: EditorState,
): { from: number; to: number; href: string } | null {
  const shown = key.getState(state);
  const { empty, from: at } = state.selection;
  if (!shown || shown.isWriting || !empty) return null;
  const [found] = shown.links.find(at, at);
  return found
    ? { from: found.from, to: found.to, href: found.spec.href as string }
    : null;
}

function follow(view: EditorView, titles: PageTitles) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isGone = false;

  const redraw = () => {
    // Other elements would end the composition. Its end draws them.
    if (isGone || view.composing) return;
    view.dispatch(view.state.tr.setMeta(key, true));
  };
  function look() {
    const ids = new Set<string>();
    forEachPlace(view.state.doc, ({ id }) => {
      if (ids.size < MAX_SHORT_IDS) ids.add(id);
    });
    void titles
      .find([...ids].map((id) => ({ kind: "short_id", id })))
      ?.then(redraw);
  }
  function lookIn(ms: number) {
    clearTimeout(timer);
    timer = setTimeout(look, ms);
  }
  const onComposed = () => setTimeout(redraw, COMPOSED_MS);

  view.dom.addEventListener("compositionend", onComposed);
  lookIn(0);
  return {
    update(_: EditorView, { doc }: EditorState) {
      if (view.state.doc !== doc) lookIn(WRITING_MS);
    },
    destroy() {
      isGone = true;
      clearTimeout(timer);
      view.dom.removeEventListener("compositionend", onComposed);
    },
  };
}

function shortIdPlugin(titles: PageTitles) {
  let view: EditorView | undefined;
  return new Plugin<Shown>({
    key,
    state: {
      init: (_, { doc }) => ({ links: draw(doc, titles), isWriting: false }),
      apply(tr, { links, isWriting }) {
        const isOther = tr.getMeta(ySyncPluginKey)?.isChangeOrigin;
        if (tr.docChanged && !isOther) isWriting = true;
        else if (tr.selectionSet && !tr.docChanged) isWriting = false;
        if (view?.composing) links = links.map(tr.mapping, tr.doc);
        else if (tr.docChanged || tr.getMeta(key)) links = draw(tr.doc, titles);
        return { links, isWriting };
      },
    },
    view(created) {
      view = created;
      return follow(created, titles);
    },
    props: {
      decorations: (state) => key.getState(state)!.links,
      handleDOMEvents: {
        // As with a reference: a click stays in the text, with Strg or Cmd it opens beside it.
        click({ editable }, event) {
          const link =
            event.target instanceof Element &&
            event.target.closest<HTMLAnchorElement>('a[data-kind="task"]');
          if (!link || !editable) return false;
          event.preventDefault();
          if (event.ctrlKey || event.metaKey) {
            window.open(link.href, "_blank", "noopener,noreferrer");
          }
          return false;
        },
      },
    },
  });
}

export const shortIds = (titles: PageTitles) =>
  Extension.create({
    name: "shortIds",
    addProseMirrorPlugins: () => [shortIdPlugin(titles)],
  });
