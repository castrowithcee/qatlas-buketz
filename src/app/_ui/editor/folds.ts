/** Sections that open and close. That is only how they are shown here: a page does not say it, so nothing is stored. */

import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { Node, ResolvedPos } from "@tiptap/pm/model";
import type { EditorView, NodeView } from "@tiptap/pm/view";

/** Everything is closed at first, like in the HTML of a page. */
class Folds {
  readonly open = new Set<string>();
  /** Shows for each section whether it is open. */
  readonly shown = new Set<() => void>();

  set(ids: string[], isOpen: boolean) {
    for (const id of ids) {
      if (isOpen) this.open.add(id);
      else this.open.delete(id);
    }
    for (const show of this.shown) show();
  }
}

const foldsKey = new PluginKey<Folds>("folds");

/** The sections around a place. With `inContent` only those whose title it is not in. */
function sectionsAround($pos: ResolvedPos, inContent: boolean): string[] {
  const ids: string[] = [];
  for (let depth = $pos.depth; depth > 0; depth--) {
    const node = $pos.node(depth);
    if (node.type.name !== "details") continue;
    const part = $pos.node(depth + 1) as Node | undefined;
    const isTitle = part?.type.name === "detailsSummary";
    if (!inContent || (part && !isTitle)) ids.push(node.attrs.id);
  }
  return ids;
}

/** Opens or closes a section. The cursor does not stay in what is no longer seen. */
export function toggleSection(view: EditorView, pos: number): boolean {
  const folds = foldsKey.getState(view.state);
  const node = view.state.doc.nodeAt(pos);
  if (!folds || node?.type.name !== "details") return false;
  const { id } = node.attrs;
  const willOpen = !folds.open.has(id);
  const { anchor, head } = view.state.selection;
  const content = pos + 1 + node.firstChild!.nodeSize;
  const isInside = (it: number) => it > content && it < pos + node.nodeSize;
  if (!willOpen && (isInside(anchor) || isInside(head))) {
    const end = content - 1;
    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, end)),
    );
  }
  folds.set([id], willOpen);
  return true;
}

/** Of the section whose title the cursor is in. */
export function toggleSectionAtTitle(view: EditorView): boolean {
  const { $from } = view.state.selection;
  return (
    $from.parent.type.name === "detailsSummary" &&
    toggleSection(view, $from.before(-1))
  );
}

/** Enter in a title goes on with what stands below it. */
export function enterSection(view: EditorView): boolean {
  const { $from } = view.state.selection;
  if ($from.parent.type.name !== "detailsSummary") return false;
  const content = view.state.doc.resolve($from.after()).nodeAfter;
  if (content?.type.name === "detailsContent") {
    const start = view.state.doc.resolve($from.after() + 1);
    view.dispatch(
      view.state.tr.setSelection(TextSelection.near(start)).scrollIntoView(),
    );
  }
  return true;
}

function sectionView(
  first: Node,
  view: EditorView,
  getPos: () => number | undefined,
): NodeView {
  let node = first;
  const folds = foldsKey.getState(view.state)!;
  const dom = document.createElement("div");
  dom.dataset.block = "details";
  const button = document.createElement("button");
  button.type = "button";
  button.contentEditable = "false";
  const contentDOM = document.createElement("div");
  dom.append(button, contentDOM);

  const show = () => {
    const isShown = folds.open.has(node.attrs.id);
    dom.toggleAttribute("data-open", isShown);
    button.setAttribute("aria-expanded", String(isShown));
    button.setAttribute(
      "aria-label",
      isShown ? "Abschnitt zuklappen" : "Abschnitt aufklappen",
    );
  };
  folds.shown.add(show);
  show();
  button.addEventListener("click", () => {
    const pos = getPos();
    if (pos !== undefined) toggleSection(view, pos);
  });
  return {
    dom,
    contentDOM,
    update(next) {
      if (next.type !== node.type) return false;
      node = next;
      show();
      return true;
    },
    stopEvent: ({ target }) => target === button,
    ignoreMutation: ({ target }) => !contentDOM.contains(target),
    destroy: () => folds.shown.delete(show),
  };
}

export const foldsPlugin = () =>
  new Plugin<Folds>({
    key: foldsKey,
    state: { init: () => new Folds(), apply: (_, folds) => folds },
    props: { nodeViews: { details: sectionView } },
    view(view) {
      const folds = foldsKey.getState(view.state)!;
      const open = (ids: string[]) => {
        const closed = ids.filter((id) => !folds.open.has(id));
        if (closed.length > 0) folds.set(closed, true);
        return closed.length > 0;
      };
      /** The outline of the page leads to headings and a notification to any block, also in a closed section. */
      const follow = () => {
        const [, id] = /^#block-(.+)$/.exec(location.hash) ?? [];
        let at: number | undefined;
        view.state.doc.descendants((node, pos) => {
          if (id && at === undefined && node.attrs.id === id) at = pos;
          return at === undefined && !node.isTextblock;
        });
        if (at === undefined) return;
        open(sectionsAround(view.state.doc.resolve(at + 1), true));
        const block = view.nodeDOM(at);
        if (!(block instanceof HTMLElement)) return;
        const isHeading = /^H\d$/.test(block.tagName);
        block.scrollIntoView({ block: isHeading ? "start" : "center" });
      };
      window.addEventListener("hashchange", follow);
      // Once the text of the server that the editor takes the place of is gone.
      const first = requestAnimationFrame(follow);
      return {
        update({ state }, before) {
          const { $anchor, $head } = state.selection;
          if (
            state.selection.eq(before.selection) &&
            state.doc === before.doc
          ) {
            return;
          }
          // Who writes in a title sees what belongs to it.
          const inContent = state.doc === before.doc;
          open([$anchor, $head].flatMap((it) => sectionsAround(it, inContent)));
        },
        destroy() {
          cancelAnimationFrame(first);
          window.removeEventListener("hashchange", follow);
        },
      };
    },
  });
