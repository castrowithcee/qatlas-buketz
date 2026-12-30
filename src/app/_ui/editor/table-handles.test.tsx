// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { EditorView } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import { useRef } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { Awareness } from "y-protocols/awareness";
import { BlockMenu } from "./block-handle";
import { canChange, type Change } from "./change";
import { createPresence } from "./presence";
import { remoteCursorsPlugin } from "./remote-cursors";
import {
  addRow,
  appendLines,
  deleteRow,
  heldNotice,
  moveColumn,
  moveLineTo,
  moveRow,
} from "./table-commands";
import { countFor, landing, TableHandles } from "./table-handles";
import { closeEditors, openEditor, p, table } from "./test-editor";
import { setTool } from "./tool-state";
import { TouchBar } from "./touch-bar";

/** Of every row. Nothing has a size in happy-dom. */
const HEIGHT = 40;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({
    left: 0,
    right: 0,
    top: 0,
    bottom: 20,
  });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
    HEIGHT,
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, HEIGHT),
  );
  for (const [name, newState] of [
    ["showPopover", "open"],
    ["hidePopover", "closed"],
  ] as const) {
    HTMLElement.prototype[name] = function (this: HTMLElement) {
      fireEvent(this, Object.assign(new Event("toggle"), { newState }));
    };
  }
});
afterEach(async () => {
  // After a drag the next click is swallowed until then.
  await new Promise((done) => setTimeout(done));
  cleanup();
  closeEditors();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Opened = ReturnType<typeof openEditor>;

function Tools({
  editor,
  isTouch,
  onNotice,
}: Pick<Opened, "editor" | "onNotice"> & { isTouch: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  return (
    <div ref={area}>
      <TableHandles
        editor={editor}
        area={area}
        isTouch={isTouch}
        onNotice={onNotice}
      />
      {isTouch ? (
        <TouchBar editor={editor} onNotice={onNotice} />
      ) : (
        <BlockMenu editor={editor} />
      )}
    </div>
  );
}
function open(isTouch = false) {
  const opened = openEditor([
    table(["a", "b"], ["c", "d"], ["e", "f"]),
    p("Danach"),
  ]);
  act(() => opened.view.focus());
  render(
    <Tools
      editor={opened.editor}
      isTouch={isTouch}
      onNotice={opened.onNotice}
    />,
  );
  return opened;
}
const bar = () => screen.queryByRole("toolbar", { name: "Tabelle bearbeiten" });
const button = (name: string) => within(bar()!).getByRole("button", { name });
const cell = ({ element }: Opened, text: string) =>
  [...element.querySelectorAll("th, td")].find(
    (it) => it.textContent === text,
  )!;
const hover = (opened: Opened, text: string) =>
  fireEvent.pointerMove(cell(opened, text), {
    pointerType: "mouse",
    buttons: 0,
  });
const rows = ({ element }: Opened) =>
  element.querySelectorAll("tr:not([data-growth])").length;
const pointer = { pointerId: 1, isPrimary: true, button: 0 };

describe("TableHandles", () => {
  it("lead back to the handle at once after its menu, before the browser says that it is closed", () => {
    const editor = open();
    act(() => editor.select("c"));
    const press = (key: string) =>
      fireEvent.keyDown(editor.view.dom, { key, altKey: true });
    const handle = "Zeile verschieben oder ändern";
    press("F10");
    fireEvent.click(button(handle));
    HTMLElement.prototype.hidePopover = () => {};
    fireEvent.click(screen.getByRole("menuitem", { name: "Zeile darunter" }));
    press("Alt");
    press("F10");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button(handle));
  });

  it("stand beside the cell below the mouse and work on it", () => {
    const editor = open();
    act(() => editor.select("Danach"));
    expect(bar()).toBeNull();
    hover(editor, "d");
    fireEvent.click(button("Zeile verschieben oder ändern"));
    const menu = screen.getByRole("menu", { name: "Zeile" });
    const item = (name: string) => within(menu).getByRole("menuitem", { name });
    expect(document.activeElement).toBe(item("Zeile darüber"));
    expect(item("Nach oben verschieben").hasAttribute("disabled")).toBe(true);
    expect(within(menu).queryByRole("menuitem", { name: "Zurück" })).toBeNull();
    fireEvent.click(item("Nach unten verschieben"));
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("b")) tr(td("e") td("f")) tr(td("c") td("d"))) p("Danach")',
    );
    expect(document.activeElement).toBe(editor.view.dom);

    hover(editor, "b");
    fireEvent.click(button("Spalte verschieben oder ändern"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Ausrichtung" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Zurück" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Spalte löschen" }));
    expect(editor.outline()).toBe(
      'table(tr(th("a")) tr(td("e")) tr(td("c"))) p("Danach")',
    );
    // Away as soon as somebody writes.
    fireEvent.keyDown(editor.view.dom, { key: "x" });
    expect(bar()).toBeNull();
  });

  it("are reached and left with the keyboard", () => {
    const editor = open();
    act(() => editor.select("c"));
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    fireEvent.keyDown(editor.view.dom, { key: "F10", altKey: true });
    expect(document.activeElement).toBe(
      button("Zeile verschieben oder ändern"),
    );
    press("ArrowRight");
    expect(document.activeElement).toBe(
      button("Spalte verschieben oder ändern"),
    );
    press("ArrowRight");
    expect(document.activeElement).toBe(button("Zeile hinzufügen"));
    press("Escape");
    expect(document.activeElement).toBe(editor.view.dom);

    act(() => editor.select("Danach"));
    fireEvent.keyDown(editor.view.dom, { key: "F10", altKey: true });
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("add one with a click, again and again", () => {
    const editor = open();
    hover(editor, "a");
    fireEvent.click(button("Zeile hinzufügen"));
    fireEvent.click(button("Zeile hinzufügen"));
    fireEvent.click(button("Spalte hinzufügen"));
    act(() => editor.type("neu"));
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("b") th("neu")) tr(td("c") td("d") td()) tr(td("e") td("f") td()) tr(td() td() td()) tr(td() td() td())) p("Danach")',
    );
  });

  it("add as many as the way is long, and only once it is let go", () => {
    const editor = open();
    const before = editor.page();
    hover(editor, "a");
    const drag = (...ways: number[]) => {
      fireEvent.pointerDown(button("Zeile hinzufügen"), {
        ...pointer,
        clientY: 100,
      });
      for (const way of ways) {
        fireEvent.pointerMove(window, { ...pointer, clientY: 100 + way });
      }
    };
    const shown = () =>
      editor.element.querySelectorAll("tr[data-growth]").length;

    drag(5 * HEIGHT, 4 * HEIGHT);
    expect(shown()).toBe(4);
    expect(document.querySelector("[data-drag-label]")!.textContent).toBe(
      "4 Zeilen",
    );
    expect(editor.page()).toEqual(before);
    fireEvent.pointerUp(window, pointer);
    // The click that follows on the same button is no other one.
    fireEvent.click(button("Zeile hinzufügen"));
    expect(shown()).toBe(0);
    expect(rows(editor)).toBe(7);
    act(() => void editor.undo());
    expect(editor.page()).toEqual(before);

    // Back at the start nothing is added, and what was there stays.
    drag(3 * HEIGHT, -5 * HEIGHT);
    expect(shown()).toBe(0);
    fireEvent.pointerUp(window, pointer);
    expect(editor.page()).toEqual(before);

    drag(2 * HEIGHT);
    expect(shown()).toBe(2);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(shown()).toBe(0);
    fireEvent.pointerUp(window, pointer);
    expect(editor.page()).toEqual(before);
  });

  it("stand at the cell with the cursor on a touch screen", () => {
    const editor = open(true);
    act(() => editor.select("Danach"));
    expect(bar()).toBeNull();
    act(() => editor.select("e"));
    expect(bar()).not.toBeNull();
    fireEvent.click(button("Zeile verschieben oder ändern"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Zeile löschen" }));
    expect(editor.outline()).toBe(
      'table(tr(th("a") th("b")) tr(td("c") td("d"))) p("Danach")',
    );
  });
});

describe("a row or column that somebody else writes in", () => {
  /** Gives the editor others, whose cursors `enter` puts before a text, or with a second one on both. */
  function openWithOthers(isTouch = false) {
    const opened = open(isTouch);
    const awareness = new Awareness(opened.doc);
    onTestFinished(() => awareness.destroy());
    const presence = createPresence(awareness);
    presence.receive(
      JSON.stringify({ type: "names", replace: true, names: { a: "Jonas" } }),
    );
    act(() => opened.editor.registerPlugin(remoteCursorsPlugin(presence)));
    const tell = (cursor: object | null, user: object) => {
      const state = { user: { key: "a", color: "blue", ...user }, cursor };
      awareness.getStates().set(7, state);
      const changed = { added: [], updated: [7], removed: [] };
      act(() => awareness.emit("change", [changed, "test"]));
    };
    const position = (pos: number) => {
      const { type, binding } = ySyncPluginKey.getState(opened.view.state)!;
      return absolutePositionToRelativePosition(pos, type, binding.mapping);
    };
    return {
      ...opened,
      enterAt: (pos: number, user = {}) =>
        tell({ anchor: position(pos), head: position(pos) }, user),
      enter: (text: string, to = text, user = {}) =>
        tell(
          {
            anchor: position(opened.placeOf(text)),
            head: position(opened.placeOf(to)),
          },
          user,
        ),
      leave: () => tell(null, {}),
      connect: (is: boolean) => act(() => presence.setConnected(is)),
    };
  }
  const ROW_HELD = "Jonas schreibt gerade in dieser Zeile.";
  const COLUMN_HELD = "Jonas schreibt gerade in dieser Spalte.";

  it("stays where it is, and every other one can be moved", () => {
    const editor = openWithOthers();
    const can = (at: string, change: Change) => {
      editor.select(at);
      const isPossible = canChange(editor.view.state, change);
      expect(editor.apply(change)).toBe(isPossible);
      if (isPossible) editor.undo();
      return isPossible;
    };
    const check = (row: boolean, column: boolean) => {
      expect(can("c", moveRow(1))).toBe(row);
      expect(can("d", moveLineTo("row", 2))).toBe(row);
      expect(can("c", moveColumn(1))).toBe(column);
      expect(can("e", moveLineTo("column", 1))).toBe(column);
    };
    check(true, true);
    editor.enter("c");
    check(false, false);
    // In the row, but in another column, and the other way round.
    editor.enter("d");
    check(false, true);
    editor.enter("a");
    check(true, false);
    editor.enter("f");
    check(true, true);
    editor.enter("Danach");
    check(true, true);
    // One end of what somebody has selected is enough.
    editor.enter("Danach", "d");
    check(false, true);
    editor.enter("d", "Danach");
    check(false, true);
    // Everything else stays possible.
    editor.enter("c");
    expect(can("c", addRow(1))).toBe(true);
    expect(can("c", deleteRow)).toBe(true);
    editor.leave();
    check(true, true);
  });

  it("cannot be moved without a connection, and everything else can", () => {
    const editor = openWithOthers();
    editor.connect(false);
    editor.select("c");
    expect(editor.apply(moveRow(1))).toBe(false);
    expect(editor.apply(moveColumn(1))).toBe(false);
    expect(heldNotice(editor.view.state, "row")).toMatch(/^Ohne Verbindung/);
    expect(editor.apply(addRow(1))).toBe(true);
    editor.connect(true);
    expect(heldNotice(editor.view.state, "row")).toBeNull();
    expect(editor.apply(moveRow(-1))).toBe(true);
  });

  it("is held in an empty cell, too", () => {
    const editor = openWithOthers();
    editor.select("e");
    editor.apply(appendLines("row", 2));
    editor.enterAt(editor.view.state.selection.from);
    expect(editor.apply(moveRow(-1))).toBe(false);
    expect(heldNotice(editor.view.state, "row")).toBe(ROW_HELD);
    editor.select("e");
    expect(editor.apply(moveRow(-1))).toBe(true);
  });

  it("is called by the name that stands at the cursor, or by none", () => {
    const editor = openWithOthers();
    const said = () => heldNotice(editor.view.state, "row");
    editor.select("c");
    editor.enter("c", "c", { key: "b" });
    expect(said()).toMatch(/^Person \d schreibt gerade/);
    editor.enter("c", "c", { key: "b", kind: "guest" });
    expect(said()).toBe("Jemand schreibt gerade in dieser Zeile.");
    // Nobody could move the header anyway.
    editor.select("a");
    editor.enter("a");
    expect(said()).toBeNull();
  });

  it("says so in the menu of the handle, as long as it is so", async () => {
    const editor = openWithOthers();
    hover(editor, "d");
    fireEvent.click(button("Zeile verschieben oder ändern"));
    const menu = screen.getByRole("menu", { name: "Zeile" });
    const down = () =>
      within(menu).getByRole<HTMLButtonElement>("menuitem", {
        name: "Nach unten verschieben",
      });
    const last = within(menu).getByRole("menuitem", { name: "Zeile löschen" });
    expect(down().disabled).toBe(false);
    act(() => last.focus());
    editor.enter("c");
    await within(menu).findByText(ROW_HELD);
    expect(down().disabled).toBe(true);
    // Who goes through the menu stays where they are.
    expect(document.activeElement).toBe(last);
    editor.leave();
    await waitFor(() => expect(down().disabled).toBe(false));
    expect(within(menu).queryByText(ROW_HELD)).toBeNull();
  });

  it.each([false, true])(
    "says so in the menu of the block, touch: %s",
    async (isTouch) => {
      const editor = openWithOthers(isTouch);
      act(() => editor.select("d"));
      editor.enter("b");
      act(() => void setTool(editor.view, "block"));
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Spalte der Tabelle" }),
      );
      await screen.findByText(COLUMN_HELD);
      expect(
        screen.getByRole<HTMLButtonElement>("menuitem", {
          name: "Nach links verschieben",
        }).disabled,
      ).toBe(true);
    },
  );

  describe("when it is dragged", () => {
    /** Three rows below each other. */
    const layOut = ({ element }: Opened) => {
      element.querySelectorAll("tr").forEach((row, index) => {
        row.getBoundingClientRect = () =>
          new DOMRect(0, index * HEIGHT, 100, HEIGHT);
      });
    };
    const start = (editor: Opened) => {
      layOut(editor);
      hover(editor, "c");
      fireEvent.pointerDown(button("Zeile verschieben oder ändern"), {
        ...pointer,
        clientY: 60,
      });
    };
    const moveTo = (clientY: number) =>
      fireEvent.pointerMove(window, { ...pointer, clientY });
    const line = () => document.querySelector("[data-drag-line]");
    const order = (editor: Opened) =>
      [...editor.element.querySelectorAll("tr")].map((it) => it.textContent);

    it("lands where it is let go", () => {
      const editor = openWithOthers();
      editor.enter("e");
      start(editor);
      moveTo(115);
      expect(line()).not.toBeNull();
      fireEvent.pointerUp(window, pointer);
      expect(order(editor)).toEqual(["ab", "ef", "cd"]);
      expect(editor.onNotice).not.toHaveBeenCalled();
    });

    it("shows no place and says why, once", () => {
      const editor = openWithOthers();
      editor.enter("d");
      start(editor);
      moveTo(110);
      moveTo(115);
      expect(line()).toBeNull();
      expect(editor.onNotice.mock.calls).toEqual([[ROW_HELD]]);
      fireEvent.pointerUp(window, pointer);
      expect(order(editor)).toEqual(["ab", "cd", "ef"]);
    });

    it("stays when somebody comes in before it is let go", () => {
      const editor = openWithOthers();
      start(editor);
      moveTo(115);
      expect(line()).not.toBeNull();
      editor.enter("d");
      expect(editor.onNotice).not.toHaveBeenCalled();
      fireEvent.pointerUp(window, pointer);
      expect(order(editor)).toEqual(["ab", "cd", "ef"]);
      expect(editor.onNotice.mock.calls).toEqual([[ROW_HELD]]);
    });
  });
});

describe("a drag", () => {
  it("adds one for every step, up to the most", () => {
    const count = (travel: number) => countFor(travel, 40, 5);
    expect([-90, 0, 4, 10, 40, 80, 160, 900].map(count)).toEqual([
      0, 0, 0, 1, 1, 2, 4, 5,
    ]);
  });

  it("lands between the others, and never before a header", () => {
    const lines = [0, 10, 20, 30].map((start) => ({ start, end: start + 10 }));
    expect(landing(lines, 1, 1, 38)).toEqual({ to: 3, edge: 40 });
    expect(landing(lines, 3, 1, 12)).toEqual({ to: 1, edge: 10 });
    expect(landing(lines, 3, 1, -5)).toEqual({ to: 1, edge: 10 });
    expect(landing(lines, 3, 0, -5)).toEqual({ to: 0, edge: 0 });
    expect(landing(lines, 1, 1, 14)).toBeNull();
    expect(landing(lines, 0, 1, 38)).toBeNull();
  });
});
