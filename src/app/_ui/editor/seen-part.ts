/** Which part of the page is seen while somebody writes in it. */

import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { scrollerOf } from "../drag";
import { seenArea } from "../place-box";

/** Between the cursor and the edge, as ProseMirror has it by itself. */
const GAP = 5;

const coverKey = new PluginKey("cover");
const coverPlugin = () =>
  new Plugin({
    key: coverKey,
    // Read each time the cursor is brought into view.
    props: {
      scrollThreshold: { left: 0, right: 0, top: 0, bottom: 0 },
      scrollMargin: { left: GAP, right: GAP, top: GAP, bottom: GAP },
    },
  });

/** How much of the window hides the cursor. ProseMirror takes the seen part for one that begins at its top. */
export function setCover(
  state: EditorState,
  { top, bottom }: { top: number; bottom: number },
) {
  const { props } = coverKey.get(state)!;
  Object.assign(props.scrollThreshold!, { top, bottom });
  Object.assign(props.scrollMargin!, { top: top + GAP, bottom: bottom + GAP });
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
        (scrollerOf(editor.view.dom) ?? window).scrollBy(0, by);
      }
    });
  },
});
