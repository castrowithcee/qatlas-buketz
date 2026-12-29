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
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countFor, landing, TableHandles } from "./table-handles";
import { closeEditors, openEditor, p, table } from "./test-editor";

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
}: Pick<Opened, "editor"> & { isTouch: boolean }) {
  const area = useRef<HTMLDivElement>(null);
  return (
    <div ref={area}>
      <TableHandles editor={editor} area={area} isTouch={isTouch} />
    </div>
  );
}
function open(isTouch = false) {
  const opened = openEditor([
    table(["a", "b"], ["c", "d"], ["e", "f"]),
    p("Danach"),
  ]);
  act(() => opened.view.focus());
  render(<Tools editor={opened.editor} isTouch={isTouch} />);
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
