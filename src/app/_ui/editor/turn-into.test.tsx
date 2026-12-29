// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { EditorView } from "@tiptap/pm/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { FRAGMENT } from "@/lib/pages/collab/shape";
import { FormatBar } from "./format-bar";
import { slashKey } from "./slash-state";
import {
  block,
  closeEditors,
  item,
  list,
  openEditor,
  p,
  table,
} from "./test-editor";
import { turnIntoOf } from "./turn-into";

beforeEach(() => {
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({
    left: 0,
    right: 0,
    top: 0,
    bottom: 20,
  });
  for (const [name, newState] of [
    ["showPopover", "open"],
    ["hidePopover", "closed"],
  ] as const) {
    HTMLElement.prototype[name] = function (this: HTMLElement) {
      fireEvent(this, Object.assign(new Event("toggle"), { newState }));
    };
  }
});
afterEach(() => {
  cleanup();
  closeEditors();
  vi.restoreAllMocks();
});

type Opened = ReturnType<typeof openEditor>;
const turn = ({ view }: Opened, id: string) =>
  turnIntoOf(view.state).find((it) => it.id === id)!.change;
const idsIn = (content: unknown) =>
  JSON.stringify(content).match(/"id":"[^"]+"/g) ?? [];

describe("turning the selection into something else", () => {
  it("turns several blocks in one step and keeps their IDs", () => {
    for (const id of [
      "heading2",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "callout-note",
      "codeBlock",
    ]) {
      const editor = openEditor([p("Eins"), p("Zwei")]);
      editor.select("Eins", "Zwei");
      const before = editor.page();
      expect(editor.apply(turn(editor, id))).toBe(true);
      const ids = idsIn(before);
      const kept = id === "codeBlock" ? ids.slice(0, 1) : ids;
      expect(idsIn(editor.page())).toEqual(expect.arrayContaining(kept));
      expect(new Set(idsIn(editor.page())).size).toBe(
        idsIn(editor.page()).length,
      );
      editor.undo();
      expect(editor.page()).toEqual(before);
      closeEditors();
    }
  });

  it("takes text out of a quote and keeps a table with the text", () => {
    const quoted = openEditor([block("blockquote", "a", {}, p("Zitat"))]);
    quoted.select("Zitat", "Zitat");
    quoted.apply(turn(quoted, "paragraph"));
    expect(quoted.outline()).toBe('p("Zitat")');

    const mixed = openEditor([table(["A", "B"]), p("Danach")]);
    mixed.select("A", "Danach");
    expect(mixed.apply(turn(mixed, "heading1"))).toBe(false);
    expect(mixed.apply(turn(mixed, "bulletList"))).toBe(true);
    expect(mixed.outline()).toBe(
      'ul(li(p() table(tr(th("A") th("B")))) li(p("Danach")))',
    );
    mixed.undo();
    expect(mixed.outline()).toContain("table(");
  });

  it("names what is there and says why something is not possible", () => {
    const editor = openEditor([table(["A"]), p("Danach")]);
    editor.view.focus();
    const onNotice = vi.fn();
    render(<FormatBar editor={editor.editor} onNotice={onNotice} />);
    act(() => editor.select("A", "A"));
    expect(screen.queryByRole("menu", { name: "Umwandeln in" })).toBeNull();
    act(() => editor.select("A", "Danach"));
    const menu = screen.getByRole("menu", {
      name: "Umwandeln in",
      hidden: true,
    });
    fireEvent.click(within(menu).getByText("Überschrift 1"));
    expect(onNotice).toHaveBeenCalledWith(
      "Eine Tabelle lässt sich nicht in eine Überschrift umwandeln.",
    );
  });

  it("changes what somebody else has written meanwhile", () => {
    const editor = openEditor([p("Mein Absatz")]);
    editor.select("Absatz", "Absatz");
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(editor.doc));
    const element = other.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
    (element.get(0) as Y.XmlText).insert(0, "Neu: ");
    Y.applyUpdate(editor.doc, Y.encodeStateAsUpdate(other), "service");
    editor.apply(turn(editor, "heading1"));
    expect(editor.outline()).toBe('h1("Neu: Mein Absatz")');
  });

  it("is offered at the end of a line with text by the slash menu", () => {
    const editor = openEditor([list("bulletList", item("Punkt "))]);
    editor.editor.commands.setTextSelection(editor.placeOf("Punkt ") + 6);
    editor.type("/check");
    const [first] = slashKey.getState(editor.view.state)!.blocks;
    expect(first).toMatchObject({ id: "turn-taskList", group: "Umwandeln in" });
    editor.press("Enter");
    expect(editor.outline()).toBe('tasks(task(p("Punkt ")))');
    editor.undo();
    expect(editor.outline()).toBe('ul(li(p("Punkt /check")))');

    const empty = openEditor([p()]);
    empty.type("/");
    const { blocks } = slashKey.getState(empty.view.state)!;
    expect(blocks.filter(({ group }) => group)).toEqual([]);
  });
});
