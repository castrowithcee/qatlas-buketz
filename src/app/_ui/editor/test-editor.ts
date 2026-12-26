/** An editor on a page of its own for tests, with everything that helps to write. */

import type { Editor } from "@tiptap/core";
import { vi } from "vitest";
import * as Y from "yjs";
import { createTypes, FRAGMENT, readState } from "@/lib/pages/collab/state";
import { createBlockId } from "@/lib/pages/format/ids";
import { FORMAT_VERSION, type UnknownNode } from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import type { Change } from "./change";
import { applyChange } from "./change";
import { createPageEditor } from "./create-editor";
import { embedding, newBases } from "./boards/open";
import type { LiveApp } from "../apps/embed/live-apps";
import type { LiveBlocks } from "./bases/live";
import type { ShownBoards } from "./boards/shown";
import type { FilesConfig } from "./files/plugin";
import type { FileStates } from "./files/states";
import { pageTools } from "./page-tools";
import { references } from "./reference";
import { textLimit } from "./text-limit";
import { PageTitles, type LoadTitles } from "./titles";

const editors: Editor[] = [];

export function closeEditors() {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
}

export const text = (value: string, ...marks: (string | object)[]) => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && {
    marks: marks.map((it) => (typeof it === "string" ? { type: it } : it)),
  }),
});

/** A block with an ID made of the given letters. Strings are text. */
export function block(
  type: string,
  id: string | null,
  attrs: object = {},
  ...content: (string | object)[]
): UnknownNode {
  const all = { ...(id !== null && { id: id.padEnd(12, "0") }), ...attrs };
  return {
    type,
    ...(Object.keys(all).length > 0 && { attrs: all }),
    ...(content.length > 0 && {
      content: content.map((it) => (typeof it === "string" ? text(it) : it)),
    }),
  };
}
export const p = (value = "", id = createBlockId()) =>
  block("paragraph", id, {}, ...(value ? [value] : []));
export const item = (value: string, ...others: object[]) =>
  block("listItem", createBlockId(), {}, p(value), ...others);
export const list = (type: string, ...items: object[]) =>
  block(type, createBlockId(), {}, ...items);
export const table = (...rows: string[][]) =>
  list(
    "table",
    ...rows.map((cells, index) =>
      list(
        "tableRow",
        ...cells.map((it) =>
          block(
            index === 0 ? "tableHeader" : "tableCell",
            null,
            {},
            ...(it ? [it] : []),
          ),
        ),
      ),
    ),
  );

/** For an editor where files can be attached. */
export const FILES: FilesConfig = {
  accountId: "a",
  pageId: "page",
  place: { kind: "teamspace", id: "t" },
  maxBytes: 10,
};

export function openEditor(
  content: unknown[],
  loadTitles: LoadTitles = async () => [],
  /** With it the editor of a description that is no longer than this. */
  maxLength?: number,
  files?: FilesConfig,
  fileStates?: FileStates,
  {
    canEmbed = true,
    shownBoards,
    liveBlocks,
    liveApps,
  }: {
    canEmbed?: boolean;
    shownBoards?: ShownBoards;
    liveBlocks?: LiveBlocks;
    liveApps?: LiveBlocks<LiveApp>;
  } = {},
) {
  const schema = maxLength === undefined ? "page" : "text";
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(content));
  const element = document.body.appendChild(document.createElement("div"));
  const onRefused = vi.fn();
  const onNotice = vi.fn();
  const titles = new PageTitles(loadTitles);
  const editor = createPageEditor({
    element,
    document: doc,
    schema,
    titles,
    fileStates,
    boards: shownBoards,
    bases: liveBlocks,
    apps: liveApps,
    extensions: [
      ...pageTools({ schema, titles, files, onNotice }),
      references,
      ...(canEmbed ? [embedding, newBases] : []),
      ...(maxLength === undefined ? [] : [textLimit(maxLength)(onRefused)]),
    ],
    onRefused,
    onUnknown: () => {
      throw new Error("The editor cannot show the page");
    },
    onChange: () => {},
  });
  editors.push(editor);
  const { view } = editor;
  const page = () => {
    const { page: stored } = readState(doc, FORMAT_VERSION);
    const check = checkPage(stored, schema);
    if (!check.ok) throw new Error(JSON.stringify(check.issues));
    return stored.content as UnknownNode[];
  };
  const placeOf = (value: string) => {
    let found = -1;
    view.state.doc.descendants((node, pos) => {
      const at = node.isText ? node.text!.indexOf(value) : -1;
      if (found < 0 && at >= 0) found = pos + at;
    });
    if (found < 0) throw new Error(`no ${value}`);
    return found;
  };
  const press = (key: string, init: KeyboardEventInit = {}) =>
    view.someProp("handleKeyDown", (handle) =>
      handle(view, new KeyboardEvent("keydown", { key, ...init })),
    ) ?? false;
  return {
    doc,
    editor,
    view,
    element,
    onRefused,
    onNotice,
    /** What is stored. Fails when that is no valid page. */
    page,
    /** The page in short: types with their text, without IDs. */
    outline: () => page().map(outline).join(" "),
    placeOf,
    /** Puts the cursor before a text, or selects from there to the end of another one. */
    select(from: string, to?: string) {
      const end = to === undefined ? placeOf(from) : placeOf(to) + to.length;
      editor.commands.setTextSelection({ from: placeOf(from), to: end });
    },
    press,
    /** One character after the other, like a keyboard. */
    type(value: string) {
      for (const it of value) {
        if (it === "\n") {
          press("Enter");
          continue;
        }
        const { from, to } = view.state.selection;
        const isHandled = view.someProp("handleTextInput", (handle) =>
          handle(view, from, to, it, () => view.state.tr.insertText(it)),
        );
        if (!isHandled) view.dispatch(view.state.tr.insertText(it));
      }
    },
    apply: (change: Change) => applyChange(view, change),
    undo: () => editor.commands.undo(),
    /** As if it came from another program. Gives back whether the editor took it. */
    paste(data: { html?: string; text?: string; files?: File[] }) {
      const event = Object.assign(new Event("paste", { cancelable: true }), {
        clipboardData: {
          files: data.files ?? [],
          getData: (type: string) =>
            (type === "text/html" ? data.html : data.text) ?? "",
        },
      });
      view.dom.dispatchEvent(event);
      return event.defaultPrevented;
    },
    /** What the selection would put into the clipboard. */
    copy: () => {
      const { dom, text: plain } = view.serializeForClipboard(
        view.state.selection.content(),
      );
      return { html: dom.innerHTML, text: plain };
    },
  };
}

const SHORT: Record<string, string> = {
  paragraph: "p",
  bulletList: "ul",
  orderedList: "ol",
  taskList: "tasks",
  listItem: "li",
  taskItem: "task",
  blockquote: "quote",
  codeBlock: "code",
  tableRow: "tr",
  tableHeader: "th",
  tableCell: "td",
  horizontalRule: "hr",
  detailsSummary: "title",
  detailsContent: "content",
  hardBreak: "br",
};

function outline(node: UnknownNode): string {
  if (node.type === "text") {
    const marks = (node.marks ?? []).map(({ type }) => type).join("+");
    return JSON.stringify(node.text) + (marks && `~${marks}`);
  }
  const attrs = { ...node.attrs };
  delete attrs.id;
  const name =
    node.type === "heading"
      ? `h${String(attrs.level)}`
      : (SHORT[node.type] ?? node.type);
  delete attrs.level;
  const shown = Object.entries(attrs)
    .map(([key, value]) => `${key}=${String(value)}`)
    .join(",");
  const content = (node.content ?? []) as UnknownNode[];
  return `${name}${shown && `[${shown}]`}(${content.map(outline).join(" ")})`;
}
