// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import {
  DOMParser,
  DOMSerializer,
  Fragment,
  Slice,
  type Node,
} from "@tiptap/pm/model";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createTypes, FRAGMENT, readState } from "@/lib/pages/collab/state";
import { canonical } from "@/lib/pages/format/canonical";
import { examplePage } from "@/lib/pages/format/example-page";
import { createRandom, randomPage } from "@/lib/pages/format/random-page";
import {
  FORMAT_VERSION,
  type Page,
  type UnknownNode,
} from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import { withNewIds } from "./block-ids";
import { createPageEditor } from "./create-editor";
import { nodeJson } from "./node-json";
import { PageTitles } from "./titles";

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function open(content: unknown[], titles: Record<string, string> = {}) {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(content));
  return { doc, ...edit(doc, titles) };
}

function edit(doc: Y.Doc, titles: Record<string, string> = {}) {
  const element = document.body.appendChild(document.createElement("div"));
  const onRefused = vi.fn();
  const onUnknown = vi.fn();
  const editor = createPageEditor({
    element,
    document: doc,
    titles: new PageTitles(async (targets) =>
      targets.flatMap((it) =>
        titles[it.id] ? [{ ...it, title: titles[it.id]! }] : [],
      ),
    ),
    onRefused,
    onUnknown,
    onChange: () => {},
  });
  editors.push(editor);
  return { editor, element, onRefused, onUnknown };
}

const pageOf = (doc: Y.Doc) => readState(doc, FORMAT_VERSION).page;
const contentOf = (doc: Y.Doc) => pageOf(doc).content as UnknownNode[];
const text = (value: string, marks?: object[]) => ({
  type: "text",
  text: value,
  ...(marks && { marks }),
});
const paragraph = (id: string, ...content: object[]) => ({
  type: "paragraph",
  attrs: { id: id.padEnd(12, "0") },
  ...(content.length > 0 && { content }),
});
const ids = (doc: Y.Doc) => contentOf(doc).map(({ attrs }) => attrs?.id);

/** Where a text begins in the editor. */
function find(editor: Editor, value: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const at = node.isText ? node.text!.indexOf(value) : -1;
    if (found < 0 && at >= 0) found = pos + at;
  });
  if (found < 0) throw new Error(`no ${value}`);
  return found;
}
const type = (editor: Editor, pos: number, value: string) =>
  editor.view.dispatch(editor.state.tr.insertText(value, pos));
const press = (editor: Editor, key: string, init: object = {}) =>
  editor.view.someProp("handleKeyDown", (handle) =>
    handle(editor.view, new KeyboardEvent("keydown", { key, ...init })),
  );

/** An inline object with every mark that y-tiptap would drop, and marks this version does not know. */
const MARKED: Page["content"] = [
  paragraph(
    "marked",
    text("Text", [
      { type: "comment", attrs: { thread: "a" } },
      { type: "comment", attrs: { thread: "b" } },
    ]),
    {
      type: "reference",
      attrs: { kind: "page", target: "page-1" },
      marks: [{ type: "bold" }, { type: "glow", attrs: { strength: 2 } }],
    },
    text(" danach", [{ type: "glow", attrs: { strength: 1 } }]),
  ),
];

describe("the page in the editor", () => {
  const pages = () => [
    canonical(examplePage()),
    { ...examplePage(), content: MARKED },
    ...Array.from({ length: 60 }, (_, index) =>
      canonical(randomPage(createRandom(900 + index))),
    ),
  ];

  it("stays as it is when it is only opened", () => {
    for (const page of pages()) {
      const { doc, editor, onUnknown } = open(page.content ?? []);
      const changed = vi.fn();
      doc.on("update", changed);
      editor.view.dispatch(editor.state.tr);
      expect(onUnknown).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(pageOf(doc)).toEqual(page);
      if (page.content?.length) {
        const content = editor.state.doc.children.map(nodeJson);
        expect(canonical({ ...page, content })).toEqual(page);
      }
    }
  });

  it("is written in without changing anything else, and stays valid", () => {
    for (const page of pages()) {
      const { doc, editor, onRefused } = open([
        ...(page.content ?? []),
        paragraph("lastlastlast", text("Ende")),
      ]);
      type(editor, find(editor, "Ende") + 4, "!");
      expect(onRefused).not.toHaveBeenCalled();
      expect(pageOf(doc)).toEqual({
        ...page,
        content: [
          ...(page.content ?? []),
          paragraph("lastlastlast", text("Ende!")),
        ],
      });
    }
  });

  it("keeps a change next to unknown content of the same paragraph", () => {
    const { doc, editor } = open(MARKED!);
    type(editor, find(editor, "danach") + 6, "!");
    const [block] = contentOf(doc);
    const [, reference, last] = block!.content as UnknownNode[];
    expect(reference).toEqual((MARKED![0] as UnknownNode).content![1]);
    expect(last).toMatchObject({ text: " danach!" });
  });

  it("writes no attribute for a table that the format does not know", () => {
    const page = canonical(examplePage());
    const { doc, editor } = open(page.content!);
    type(editor, find(editor, "eins"), "x");
    press(editor, "Enter");
    expect(checkPage(pageOf(doc)).ok).toBe(true);
    const table = contentOf(doc).find((it) => it.type === "table")!;
    expect(JSON.stringify(table)).not.toMatch(/colspan|rowspan|null/);
  });

  it("copies every block with all of its attributes", () => {
    const page = { ...canonical(examplePage()) };
    page.content = [...page.content!, ...MARKED!];
    const { editor } = open(page.content);
    const { doc: root, schema } = editor.state;
    const html = document.createElement("div");
    html.append(
      DOMSerializer.fromSchema(schema).serializeFragment(root.content),
    );
    const copy = DOMParser.fromSchema(schema).parse(html);
    const plain = (nodes: readonly Node[]) =>
      JSON.parse(
        JSON.stringify(nodes.map(nodeJson))
          .replace(/"id":"[^"]+",?/g, "")
          .replaceAll(',"attrs":{}', ""),
      );
    expect(plain(copy.children)).toEqual(plain(root.children));
  });

  it("shows titles only as far as they may be seen", async () => {
    const { element } = open(canonical(examplePage()).content!, {
      "page-1": "Fahrplan <b>",
      "file-2": "bild.png",
    });
    await vi.waitFor(() => expect(element.textContent).toContain("Fahrplan"));
    expect(element.textContent).toContain("Fahrplan <b>");
    expect(element.textContent).toContain("Keine Berechtigung");
    expect(element.textContent).not.toContain("task-1");
    expect(element.querySelector("figure img")?.getAttribute("src")).toBe(
      "/api/v1/files/file-2/content",
    );
    expect(element.textContent).toContain("Unbekannter Baustein");
    expect(element.textContent).toContain("poll: Morgen");
  });

  it("shows no address and no colour that the format does not allow", () => {
    const { element } = open([
      paragraph(
        "a",
        text("Link", [
          { type: "link", attrs: { href: "javascript:alert(1)" } },
        ]),
        text("Farbe", [
          { type: "color", attrs: { text: "red;background:url(x)" } },
        ]),
      ),
    ]);
    expect(element.innerHTML).toContain("Farbe");
    expect(element.innerHTML).not.toMatch(/javascript|url\(/);
    expect(element.querySelector("a")).toBeNull();
  });

  it("can show an unknown type that comes in later only with another editor", () => {
    const { doc, editor, onUnknown } = open([paragraph("a", text("Text"))]);
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const poll = { type: "poll", attrs: { id: "poll00000000", options: [1] } };
    other.getXmlFragment(FRAGMENT).insert(1, createTypes([poll]));
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(onUnknown).toHaveBeenCalledExactlyOnceWith(true);
    type(editor, 1, "verloren");
    expect(contentOf(doc)).toEqual([paragraph("a", text("Text")), poll]);

    const next = edit(doc);
    type(next.editor, 1, "Mehr ");
    expect(next.onUnknown).not.toHaveBeenCalled();
    expect(contentOf(doc)).toEqual([paragraph("a", text("Mehr Text")), poll]);
  });

  it("removes nothing of a block it can never show", () => {
    const mixed = {
      type: "poll",
      attrs: { id: "poll00000000" },
      content: [text("lose"), paragraph("inside")],
    };
    const { doc, onUnknown } = open([mixed, paragraph("a")]);
    expect(onUnknown).toHaveBeenCalledWith(false);
    expect(contentOf(doc)[0]).toEqual(mixed);
  });

  it("writes nothing into an empty page before somebody does", () => {
    const { doc, editor } = open([]);
    expect(doc.getXmlFragment(FRAGMENT).length).toBe(0);
    type(editor, 1, "Hallo");
    expect(checkPage(pageOf(doc)).ok).toBe(true);
    expect(contentOf(doc)).toMatchObject([{ content: [text("Hallo")] }]);
  });
});

describe("block IDs", () => {
  const first = "a".padEnd(12, "0");

  it("stay with the first part with text of a block that is split", () => {
    const { doc, editor } = open([paragraph("a", text("EinsZwei"))]);
    editor.commands.setTextSelection(5);
    editor.commands.splitBlock();
    expect(ids(doc)[0]).toBe(first);
    expect(ids(doc)[1]).toMatch(/^[a-z][a-z0-9]{11}$/);
    expect(ids(doc)[1]).not.toBe(first);

    const other = open([paragraph("a", text("Zwei"))]);
    other.editor.commands.setTextSelection(1);
    other.editor.commands.splitBlock();
    expect(ids(other.doc)[1]).toBe(first);
    expect(ids(other.doc)[0]).not.toBe(first);
  });

  it("stay with the front block of two that are joined, and with a changed type", () => {
    const { doc, editor } = open([
      paragraph("a", text("Eins")),
      paragraph("b", text("Zwei")),
    ]);
    editor.commands.setNode("heading", { level: 2 });
    editor.commands.setTextSelection(find(editor, "Zwei"));
    editor.commands.joinBackward();
    expect(contentOf(doc)).toHaveLength(1);
    expect(ids(doc)).toEqual([first]);
  });

  it("are new for each item of a list that is written on", () => {
    const { doc, editor } = open([
      {
        type: "taskList",
        attrs: { id: "list00000000" },
        content: [
          {
            type: "taskItem",
            attrs: { id: "item00000000", checked: true },
            content: [paragraph("a", text("Eins"))],
          },
        ],
      },
    ]);
    editor.commands.setTextSelection(find(editor, "Eins") + 4);
    press(editor, "Enter");
    expect(checkPage(pageOf(doc)).ok).toBe(true);
    const items = contentOf(doc)[0]!.content as UnknownNode[];
    expect(items.map((it) => it.attrs?.checked)).toEqual([true, undefined]);
    expect(items[0]!.attrs?.id).toBe("item00000000");
  });

  it("are others in a copy, also inside of unknown blocks", () => {
    const { editor } = open([
      paragraph("a", text("Text")),
      {
        type: "poll",
        attrs: { id: "poll00000000", ref: "x" },
        content: [paragraph("b", text("Morgen"))],
      },
    ]);
    const { content } = editor.state.doc;
    const copy = withNewIds(content);
    const all = JSON.stringify(copy.toJSON());
    expect(all).not.toMatch(/a00000000000|b00000000000|poll00000000/);
    expect(all.replace(/"id":"[^"]+"/g, "")).toBe(
      JSON.stringify(content.toJSON()).replace(/"id":"[^"]+"/g, ""),
    );
  });

  it("come without a new element, which would end what a keyboard composes", () => {
    const { doc, editor, element } = open([]);
    const block = element.querySelector("p");
    type(editor, 1, "ü");
    expect(ids(doc)[0]).toMatch(/^[a-z][a-z0-9]{11}$/);
    expect(element.querySelector("p")).toBe(block);
    editor.commands.updateAttributes("paragraph", { color: "red" });
    expect(element.querySelector("p")).toBe(block);
    expect(block!.dataset.color).toBe("red");
  });

  it("move with a block", () => {
    const { doc, editor } = open([
      paragraph("a", text("Eins")),
      paragraph("b", text("Zwei")),
    ]);
    const node = editor.state.doc.firstChild!;
    editor.view.dispatch(
      editor.state.tr.delete(0, node.nodeSize).insert(node.nodeSize, node),
    );
    expect(ids(doc)).toEqual(["b".padEnd(12, "0"), first]);
  });
});

describe("limits", () => {
  it("refuses what the service would and says why", () => {
    let content: UnknownNode[] = [paragraph("a", text("tief"))];
    for (let level = 0; level < 9; level++) {
      const id = `quote${level}`.padEnd(12, "0");
      content = [{ type: "blockquote", attrs: { id }, content }];
    }
    const { doc, editor, onRefused } = open(content);
    const before = pageOf(doc);
    editor.commands.setTextSelection(find(editor, "tief"));
    editor.commands.wrapIn("blockquote");
    expect(onRefused).toHaveBeenCalledWith("too_deep");
    expect(pageOf(doc)).toEqual(before);
    type(editor, find(editor, "tief"), "so ");
    expect(JSON.stringify(pageOf(doc))).toContain("so tief");
  });

  it("draws nothing more once it is closed, also when titles come late", async () => {
    const { editor, element } = open(MARKED!, { "page-1": "Ziel" });
    const reference = [...element.querySelectorAll("span")].find(
      (it) => it.textContent === "…",
    )!;
    editor.destroy();
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reference.textContent).toBe("…");
  });

  it("replaces control characters of a pasted text", () => {
    const { doc, editor } = open([paragraph("a", text("Text"))]);
    const node = editor.schema.nodes.paragraph!.create(
      null,
      editor.schema.text("a\tb\u0007"),
    );
    let pasted = new Slice(Fragment.from(node), 1, 1);
    editor.view.someProp("transformPasted", (transform) => {
      pasted = transform(pasted, editor.view, false);
    });
    editor.view.dispatch(editor.state.tr.replaceSelection(pasted));
    expect(checkPage(pageOf(doc)).ok).toBe(true);
    expect(JSON.stringify(pageOf(doc))).toContain("a b ");
  });
});
