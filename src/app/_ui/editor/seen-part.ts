/** Which part of the page is seen while somebody writes in it. */

import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { scrollerOf } from "../drag";
import { seenArea } from "../place-box";

/** Between the cursor and the edge, as ProseMirror has it by itself. */
const GAP = 5;

/** The bar that is pinned over the end of what the editor stands in, as `[data-pinned]` in the style sheet. */
const pinnedOver = (dom: Element): number =>
  dom.closest("[data-pinned]")
    ? 0
    : (document.querySelector<HTMLElement>("[data-pinned]")?.offsetHeight ?? 0);

const coverKey = new PluginKey<{ top: number; bottom: number }>("cover");
const coverPlugin = () => {
  let dom: Element | null = null;
  const cover = { top: 0, bottom: 0 };
  const bottom = () => cover.bottom + (dom ? pinnedOver(dom) : 0);
  return new Plugin({
    key: coverKey,
    state: { init: () => cover, apply: () => cover },
    view(view) {
      dom = view.dom;
      return {};
    },
    // Read each time the cursor is brought into view.
    props: {
      scrollThreshold: {
        left: 0,
        right: 0,
        get top() {
          return cover.top;
        },
        get bottom() {
          return bottom();
        },
      },
      scrollMargin: {
        left: GAP,
        right: GAP,
        get top() {
          return cover.top + GAP;
        },
        get bottom() {
          return bottom() + GAP;
        },
      },
    },
  });
};

/** How much of the window hides the cursor. ProseMirror takes the seen part for one that begins at its top. */
export function setCover(
  state: EditorState,
  cover: { top: number; bottom: number },
) {
  Object.assign(coverKey.getState(state)!, cover);
}

/** Something in the text that has to stay where it is: the cursor, or without one in view the first block that is. */
function anchorIn({ view }: Editor): { top: number; now: () => number } | null {
  const seen = seenArea();
  if (view.hasFocus()) {
    const now = () => view.coordsAtPos(view.state.selection.head).top;
    const top = now();
    if (top >= seen.top && top < seen.top + seen.height) return { top, now };
  }
  const first = [...view.dom.children].find(
    (it) => it.getBoundingClientRect().bottom > seen.top,
  );
  if (!first) return null;
  const { top } = first.getBoundingClientRect();
  return {
    top,
    now: () => (first.isConnected ? first.getBoundingClientRect().top : top),
  };
}

/** What others change above moves neither the cursor nor what is read. Safari does not see to that by itself. */
export const SeenPart = Extension.create({
  name: "seenPart",
  addProseMirrorPlugins: () => [coverPlugin()],
  onCreate() {
    const { editor } = this;
    let anchor: ReturnType<typeof anchorIn> = null;
    editor.on("beforeTransaction", ({ transaction }) => {
      const change = transaction.getMeta(ySyncPluginKey);
      const isOther = change?.isChangeOrigin && !change.isUndoRedoOperation;
      anchor = isOther ? anchorIn(editor) : null;
    });
    editor.on("transaction", () => {
      if (!anchor) return;
      const by = anchor.now() - anchor.top;
      anchor = null;
      if (Math.abs(by) >= 1) {
        (scrollerOf(editor.view.dom.parentElement) ?? window).scrollBy(0, by);
      }
    });
  },
});
