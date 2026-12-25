import { Extension } from "@tiptap/core";
import { DOMSerializer, type Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { NodeViewConstructor } from "@tiptap/pm/view";
import { listLinkAddresses, listTargets } from "@/lib/pages/collab/targets";
import { pageToHtml } from "@/lib/pages/format/html";
import { withSymbols } from "../symbol-html";
import { nodeJson } from "./node-json";
import type { ShownBoards } from "./boards/shown";
import type { FileStates } from "./files/states";
import type { LinkPreviews } from "./links/previews";
import type { PageTitles } from "./titles";

/**
 * What is shown, but not written in: the same checked HTML that a reader gets. The node keeps what stands in it,
 * known or not.
 */
const atomView =
  (
    titles: PageTitles,
    states?: FileStates,
    previews?: LinkPreviews,
    boards?: ShownBoards,
  ): NodeViewConstructor =>
  (first, view) => {
    const { type } = first;
    const dom: HTMLElement = document.createElement(
      first.isInline ? "span" : "div",
    );
    if (!first.isInline) {
      // Chromium moves the selection of such a block to the start of the page when text in it can be selected.
      dom.style.userSelect = "none";
      dom.style.setProperty("-webkit-user-select", "none");
    }
    let shown = first;
    let isGone = false;
    let watched: string | undefined;
    let shownState: string | undefined;
    let stop: (() => void) | undefined;
    let html: string | undefined;

    let address: string | undefined;
    let stopPreview: (() => void) | undefined;

    function followPreview(href: string | undefined) {
      if (!previews || href === address) return;
      stopPreview?.();
      address = href;
      stopPreview =
        href === undefined ? undefined : previews.watch(href, () => render());
    }

    // A click selects the node and must not leave the text; with Strg or Cmd it opens beside it.
    dom.addEventListener("click", (event) => {
      const link = (event.target as Element).closest("a");
      // The name in a file block opens the file, the rest of the block selects it. So does the link of a board.
      if (!link || !view.editable || ["file", "board"].includes(type.name)) {
        return;
      }
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        window.open(link.href, "_blank", "noopener,noreferrer");
      }
    });

    function followBoard() {
      const board: unknown = shown.attrs.board;
      const id = typeof board === "string" ? board : undefined;
      if (!boards || id === watched) return;
      stop?.();
      watched = id;
      stop =
        id === undefined
          ? undefined
          : boards.watch(id, () => {
              titles.forget("board", id);
              render(true);
            });
    }

    function follow() {
      if (type.name === "board") return followBoard();
      const file: unknown = shown.attrs.file;
      const id = typeof file === "string" ? file : undefined;
      if (!states || id === watched) return;
      stop?.();
      watched = id;
      stop =
        id === undefined
          ? undefined
          : states.watch(id, () => {
              const isHidden = titles.title("file", id) === undefined;
              if (isHidden) titles.forget("file", id);
              else if (states.state(id) === shownState) return;
              render();
            });
    }

    /** `isStill`: what is shown stays until the answer is there. */
    function render(isStill = false) {
      follow();
      const json = nodeJson(shown);
      followPreview(listLinkAddresses([json])[0]);
      const waiting = titles.find(listTargets([json]));
      if (waiting) {
        if (!isStill) {
          dom.textContent = "…";
          html = undefined;
        }
        void waiting.then(() => {
          if (!isGone) render();
        });
        return;
      }
      const next = pageToHtml(
        { type: "doc", content: [json] },
        {
          symbols: titles.symbol,
          titles: titles.title,
          statuses: titles.status,
          places: titles.place,
          scans: states?.state,
          href: titles.href,
          fileUrl: titles.fileUrl,
          previews: previews?.card,
          pictures: titles.picture,
        },
      );
      shownState = watched === undefined ? undefined : states?.state(watched);
      // A picture that stays the same must not load again.
      if (next === html) return;
      html = next;
      const { content } = Object.assign(document.createElement("template"), {
        innerHTML: withSymbols(next),
      });
      // An object among text comes in a paragraph.
      const source =
        shown.isInline && content.firstElementChild?.localName === "p"
          ? content.firstElementChild
          : content;
      dom.replaceChildren(...source.childNodes);
    }
    render();
    return {
      dom,
      update(node: Node) {
        if (node.type !== type) return false;
        if (!node.eq(shown)) {
          shown = node;
          render();
        }
        return true;
      },
      // The way to a board also works with the keyboard, whose keys would change the text otherwise.
      stopEvent: ({ target }) =>
        type.name === "board" &&
        target instanceof Element &&
        target.closest("a") !== null,
      destroy() {
        isGone = true;
        stop?.();
        stopPreview?.();
      },
    };
  };

/**
 * Takes over other attributes without a new element. A new one would end what an on-screen keyboard is composing,
 * such as an umlaut, whenever the block gets an ID or somebody else changes its colour.
 */
const textView: NodeViewConstructor = (first) => {
  const render = (node: Node) =>
    DOMSerializer.renderSpec(document, node.type.spec.toDOM!(node)) as {
      dom: HTMLElement;
      contentDOM: HTMLElement;
    };
  const { dom, contentDOM } = render(first);
  return {
    dom,
    contentDOM,
    update(node: Node) {
      const next = render(node).dom;
      if (node.type !== first.type || next.tagName !== dom.tagName) {
        return false;
      }
      for (const { name } of [...dom.attributes]) {
        if (!next.hasAttribute(name)) dom.removeAttribute(name);
      }
      for (const { name, value } of next.attributes) {
        if (dom.getAttribute(name) !== value) dom.setAttribute(name, value);
      }
      return true;
    },
  };
};

/** A checkbox, so that a task can be done with a finger as well as with the keyboard. */
const taskView: NodeViewConstructor = (first, view, getPos) => {
  const dom = document.createElement("li");
  const box = document.createElement("input");
  box.type = "checkbox";
  box.ariaLabel = "Erledigt";
  const holder = document.createElement("label");
  holder.contentEditable = "false";
  holder.append(box);
  const contentDOM = document.createElement("div");
  contentDOM.dataset.content = "";
  dom.append(holder, contentDOM);

  const show = (node: Node) => {
    box.checked = node.attrs.checked === true;
    dom.dataset.checked = String(box.checked);
  };
  show(first);
  box.addEventListener("click", (event) => {
    const pos = getPos();
    if (!view.editable || pos === undefined) return event.preventDefault();
    view.dispatch(
      // Only the check itself is part of the format.
      view.state.tr.setNodeAttribute(pos, "checked", box.checked || null),
    );
  });
  return {
    dom,
    contentDOM,
    update(node: Node) {
      if (node.type !== first.type) return false;
      show(node);
      return true;
    },
    stopEvent: ({ target }) => holder.contains(target as HTMLElement),
    ignoreMutation: ({ target }) => !contentDOM.contains(target),
  };
};

/** Views of all nodes that are more than an element with content. */
export const nodeViews = (
  titles: PageTitles,
  states?: FileStates,
  previews?: LinkPreviews,
  boards?: ShownBoards,
) =>
  Extension.create({
    name: "nodeViews",
    addProseMirrorPlugins() {
      const atoms = Object.values(this.editor.schema.nodes).filter(
        ({ name, spec }) =>
          spec.atom && !["hardBreak", "horizontalRule"].includes(name),
      );
      return [
        new Plugin({
          props: {
            nodeViews: {
              ...Object.fromEntries(
                atoms.map(({ name }) => [
                  name,
                  atomView(titles, states, previews, boards),
                ]),
              ),
              taskItem: taskView,
              paragraph: textView,
              heading: textView,
            },
          },
        }),
      ];
    },
  });
