// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EmbedObject } from "@/lib/pages/embeddable";
import type { BlockPlace } from "../embed/open-page";
import { insertDrop, locateDrop, takeBackDrop } from "./drops";
import { block, closeEditors, item, list, openEditor, p } from "./test-editor";

afterEach(() => {
  closeEditors();
  vi.restoreAllMocks();
});

const BOARD: EmbedObject = { kind: "board", id: "b1" };
const PAGE: EmbedObject = { kind: "page", id: "s1" };
const id = (name: string) => name.padEnd(12, "0");
type Opened = ReturnType<typeof openEditor>;

const insert = (
  { view }: Opened,
  object: EmbedObject,
  place: Partial<BlockPlace>,
) =>
  insertDrop(
    view,
    { ...object, contentType: null },
    { block: "", side: "after", other: null, ...place },
  );
const inserted = (editor: Opened, object: EmbedObject, place: object) => {
  const blocks = insert(editor, object, place);
  if (typeof blocks === "string") throw new Error(blocks);
  return blocks;
};

/** Points at a text: every block is as high as the pixels given here say, 40 for each line of text. */
function pointAt({ view, placeOf }: Opened, text: string, isUpper: boolean) {
  const lines = [...view.dom.querySelectorAll("p, td, th")];
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const own = lines.filter((it) => this.contains(it));
      const top = lines.indexOf(own[0]!) * 40;
      return new DOMRect(0, top, 300, own.length * 40);
    },
  );
  const pos = placeOf(text);
  vi.spyOn(view, "posAtCoords").mockReturnValue({
    pos,
    inside: -1,
    affinity: 1,
  });
  const line = lines.findIndex((it) => it.textContent.includes(text));
  return { x: 10, y: line * 40 + (isUpper ? 10 : 30) };
}
const placeAt = (
  editor: Opened,
  text: string,
  isUpper: boolean,
  kind: EmbedObject["kind"] = "board",
) => locateDrop(editor.view, kind, pointAt(editor, text, isUpper));

describe("the place of a drop on the page", () => {
  const content = [
    p("Eins", id("a")),
    p("Zwei", id("b")),
    list("bulletList", item("Punkt"), item("Strich")),
    block(
      "columns",
      "cols",
      {},
      block("column", "left", {}, p("Links", id("l"))),
      block("column", "right", {}, p("Rechts", id("r"))),
    ),
    p("Ende", id("e")),
  ];

  it("is before or behind the block at the pointer, with the one across", () => {
    const editor = openEditor(content);
    expect(placeAt(editor, "Zwei", true)).toEqual({
      place: { block: id("b"), side: "before", other: id("a") },
      mark: { left: 0, top: 40, width: 300 },
    });
    expect(placeAt(editor, "Zwei", false)).toMatchObject({
      place: { block: id("b"), side: "after" },
      mark: { top: 80 },
    });
    expect(placeAt(editor, "Eins", true)!.place).toMatchObject({ other: null });
    expect(placeAt(editor, "Links", false, "page")!.place).toEqual({
      block: id("l"),
      side: "after",
      other: null,
    });
  });

  it("is beside what cannot hold it", () => {
    const editor = openEditor(content);
    const around = editor.page()[2]!.attrs!.id;
    expect(placeAt(editor, "Punkt", true)!.place).toMatchObject({
      block: around,
      side: "before",
    });
    const table = list(
      "table",
      list("tableRow", block("tableHeader", null, {}, "Kopf")),
      list("tableRow", block("tableCell", null, {}, "Zelle")),
    );
    const tabled = openEditor([p("Davor"), table, p("Danach")]);
    expect(placeAt(tabled, "Zelle", false)!.place).toMatchObject({
      block: tabled.page()[1]!.attrs!.id,
      side: "after",
    });
  });

  it("is none on a page that cannot be written", () => {
    const editor = openEditor(content);
    editor.editor.setEditable(false);
    expect(placeAt(editor, "Zwei", true)).toBeNull();
    expect(insert(editor, BOARD, { block: id("b") })).toBe("gone");
  });
});

describe("dropping on the page", () => {
  it("puts the block of the slash menu between two others, as a step of its own", () => {
    const editor = openEditor([p("Eins", id("a")), p("Zwei", id("b"))]);
    editor.select("Zwei");
    editor.type("Und ");
    const [added, ...more] = inserted(editor, BOARD, {
      block: id("b"),
      side: "before",
    });
    expect(more).toEqual([]);
    expect(editor.page()[1]).toEqual({
      type: "board",
      attrs: { id: added, board: "b1" },
    });
    inserted(editor, PAGE, { block: id("a") });
    expect(editor.outline()).toBe(
      'p("Eins") p(reference[kind=page,target=s1]()) board[board=b1]() p("Und Zwei")',
    );
    editor.undo();
    editor.undo();
    expect(editor.outline()).toBe('p("Eins") p("Und Zwei")');
  });

  it("never takes the place of a paragraph, and leaves room at the end", () => {
    const editor = openEditor([p("Eins", id("a")), p("", id("b"))]);
    expect(inserted(editor, BOARD, { block: id("b") })).toHaveLength(2);
    expect(editor.outline()).toBe('p("Eins") p() board[board=b1]() p()');
  });

  it("finds the place from its other side, or says that it is gone", () => {
    const editor = openEditor([p("Eins", id("a")), p("Zwei", id("b"))]);
    inserted(editor, BOARD, {
      block: id("x"),
      side: "before",
      other: id("a"),
    });
    expect(editor.outline()).toBe('p("Eins") board[board=b1]() p("Zwei")');
    const before = editor.page();
    expect(insert(editor, BOARD, { block: id("x"), other: id("y") })).toBe(
      "gone",
    );
    expect(editor.page()).toEqual(before);
  });

  it("goes into a column, and not into a list", () => {
    const editor = openEditor([
      list(
        "bulletList",
        block("listItem", "i", {}, p("Punkt")),
        block("listItem", "j", {}, p("Strich")),
      ),
      block(
        "columns",
        "cols",
        {},
        block("column", "left", {}, p("Links", id("l"))),
        block("column", "right", {}, p("Rechts")),
      ),
    ]);
    inserted(editor, BOARD, { block: id("l") });
    expect(editor.outline()).toContain('column(p("Links") board[board=b1]())');
    expect(insert(editor, BOARD, { block: id("i") })).toBe("gone");
  });
});

describe("taking a drop back", () => {
  it("leaves the page as it was, and does so only once", () => {
    const content = [p("Eins", id("a")), p("Zwei", id("b"))];
    for (const object of [BOARD, PAGE]) {
      const editor = openEditor(content);
      const before = editor.page();
      const blocks = inserted(editor, object, { block: id("b") });
      expect(takeBackDrop(editor.view, object, blocks)).toBe("taken");
      expect(editor.page()).toEqual(before);
      expect(takeBackDrop(editor.view, object, blocks)).toBe("gone");
    }
  });

  it("keeps what is written beside a reference, and any other block", () => {
    const editor = openEditor([p("Eins", id("a")), p("Zwei", id("b"))]);
    const blocks = inserted(editor, PAGE, { block: id("a") });
    const { view } = editor;
    let line = -1;
    view.state.doc.descendants((node, pos) => {
      if (node.attrs.id === blocks[0]) line = pos;
    });
    view.dispatch(view.state.tr.insertText("Siehe ", line + 1));
    const before = editor.page();
    expect(takeBackDrop(view, PAGE, blocks)).toBe("kept");
    expect(takeBackDrop(view, BOARD, blocks)).toBe("gone");
    expect(takeBackDrop(view, BOARD, [id("a")])).toBe("gone");
    expect(editor.page()).toEqual(before);
  });

  it("keeps the paragraph behind it once somebody writes there", () => {
    const editor = openEditor([p("Eins", id("a"))]);
    const blocks = inserted(editor, BOARD, { block: id("a") });
    editor.type("Weiter");
    expect(takeBackDrop(editor.view, BOARD, blocks)).toBe("taken");
    expect(editor.outline()).toBe('p("Eins") p("Weiter")');
  });
});
