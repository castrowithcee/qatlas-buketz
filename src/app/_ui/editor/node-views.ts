import { Extension } from "@tiptap/core";
import { DOMSerializer, type Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import type { NodeViewConstructor } from "@tiptap/pm/view";
import { listLinkAddresses, listTargets } from "@/lib/pages/collab/targets";
import { pageToHtml } from "@/lib/pages/format/html";
import { showsBase } from "@/lib/pages/format/schema";
import type { LivePart } from "../bases/live-bases";
import { withSymbols } from "../symbol-html";
import { nodeJson } from "./node-json";
import type { LiveApp } from "../apps/embed/live-apps";
import type { LiveBlocks } from "./bases/live";
import type { ShownBoards } from "./boards/shown";
import { asStep } from "./change";
import type { FileStates } from "./files/states";
import type { LinkPreviews } from "./links/previews";
import type { PageTitles } from "./titles";

const CONTROLS =
  "a, button, input, select, textarea, dialog, [popover], [contenteditable='true']";

function takeAttributes(dom: Element, next: Element) {
  for (const { name } of [...dom.attributes]) {
    if (!next.hasAttribute(name)) dom.removeAttribute(name);
  }
  for (const { name, value } of next.attributes) {
    if (dom.getAttribute(name) !== value) dom.setAttribute(name, value);
  }
}

/** What a form or a button stands for, undefined for a base with its entries. */
function partOf({ type, attrs }: Node): LivePart | undefined {
  if (type.name === "form") return { type: "form", formId: attrs.form };
  if (type.name !== "button") return undefined;
  const { field: fieldId, entry: entryId, label } = attrs;
  return { type: "button", fieldId, entryId, label };
}
const attrsOf = (part: LivePart): Record<string, string> =>
  part.type === "form"
    ? { form: part.formId }
    : { field: part.fieldId, entry: part.entryId, label: part.label };

type Content = { childNodes: NodeListOf<ChildNode> };

const isAlike = ({ childNodes: a }: Content, { childNodes: b }: Content) =>
  a.length === b.length &&
  [...a].every(
    (it, index): boolean =>
      it.nodeName === b[index]!.nodeName && isAlike(it, b[index]!),
  );

function takeValues(dom: Content, next: Content) {
  dom.childNodes.forEach((it, index) => {
    const other = next.childNodes[index]!;
    if (it instanceof Element) takeAttributes(it, other as Element);
    else if (it.nodeValue !== other.nodeValue) it.nodeValue = other.nodeValue;
    takeValues(it, other);
  });
}

/**
 * Keeps the elements when only their values change: the way to a board may have the focus while somebody draws on it.
 * With another structure all of them are new. In part, Safari leaves what stands beside a growing card where it was.
 */
function takeContent(dom: Element, next: Content) {
  if (isAlike(dom, next)) takeValues(dom, next);
  else dom.replaceChildren(...next.childNodes);
}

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
    bases?: LiveBlocks,
    apps?: LiveBlocks<LiveApp>,
  ): NodeViewConstructor =>
  (first, view, getPos) => {
    const { type } = first;
    const dom: HTMLElement = document.createElement(
      first.isInline ? "span" : "div",
    );
    if (!first.isInline) {
      // Chromium moves the selection of such a block to the start of the page when text in it can be selected.
      dom.style.userSelect = "none";
      dom.style.setProperty("-webkit-user-select", "none");
    }
    /** What a base or an app shows stands beside the HTML that it hides. */
    const kind = showsBase(type.name)
      ? "base"
      : type.name === "app"
        ? "app"
        : null;
    const source = kind && { base: bases, app: apps }[kind];
    const live = source ? document.createElement("div") : null;
    const holder = live ? document.createElement("div") : dom;
    if (live) {
      live.setAttribute(`data-live-${kind}`, "");
      dom.append(holder);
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
      // The name in a file block opens the file, the rest of the block selects it. So does the link of a board, base or app.
      if (
        !link ||
        !view.editable ||
        ["file", "board", "app"].includes(type.name) ||
        showsBase(type.name)
      ) {
        return;
      }
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        window.open(link.href, "_blank", "noopener,noreferrer");
      }
    });

    function followObject(
      kind: "board" | "base" | "app",
      objects?: ShownBoards,
    ) {
      const object: unknown = shown.attrs[kind];
      const id = typeof object === "string" ? object : undefined;
      if (!objects || id === watched) return;
      stop?.();
      watched = id;
      stop =
        id === undefined
          ? undefined
          : objects.watch(id, () => {
              titles.forget(kind, id);
              render(true);
            });
    }

    const set = (attrs: Record<string, string>) => {
      const pos = getPos();
      if (pos === undefined || !view.editable) return;
      const { tr } = view.state;
      for (const [key, value] of Object.entries(attrs)) {
        tr.setNodeAttribute(pos, key, value);
      }
      view.dispatch(asStep(tr));
    };

    /** Only who sees the object has a place for what it shows. */
    function showLive() {
      if (!live) return;
      const { attrs } = shown;
      const name = attrs[kind!] && titles.title(kind!, attrs[kind!]);
      if (name) dom.append(live);
      else live.remove();
      if (!name) source!.set(live, null);
      else if (kind === "base") {
        bases!.set(live, {
          baseId: attrs.base,
          viewId: attrs.view ?? undefined,
          part: partOf(shown),
          name,
          setView: (view) => set({ view }),
          setPart: (next) => set(attrsOf(next)),
        });
      } else {
        apps!.set(live, {
          appId: attrs.app,
          startId: attrs.start ?? undefined,
          name,
          setStart: (start) => set({ start }),
        });
      }
    }

    function follow() {
      if (type.name === "board") return followObject("board", boards);
      if (showsBase(type.name)) return followObject("base", bases);
      if (type.name === "app") return followObject("app", apps);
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
          holder.textContent = "…";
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
          statusLooks: titles.statusLook,
          places: titles.place,
          scans: states?.state,
          href: titles.href,
          fileUrl: titles.fileUrl,
          previews: previews?.card,
          pictures: titles.picture,
          inInterface: true,
        },
      );
      showLive();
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
      takeContent(holder, source);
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
      // The way to a board also works with the keyboard, whose keys would change the text otherwise. Entries keep
      // everything to themselves, only the bar above them selects the block.
      stopEvent: ({ target }) =>
        target instanceof Element &&
        (live?.contains(target)
          ? target.closest("[data-live-bar]") === null ||
            target.closest(CONTROLS) !== null
          : type.name === "board" && target.closest("a") !== null),
      ignoreMutation: ({ target, type }) =>
        type !== "selection" || (live?.contains(target) ?? false),
      destroy() {
        isGone = true;
        if (live) source!.set(live, null);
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
      takeAttributes(dom, next);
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
  bases?: LiveBlocks,
  apps?: LiveBlocks<LiveApp>,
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
                  atomView(titles, states, previews, boards, bases, apps),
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
