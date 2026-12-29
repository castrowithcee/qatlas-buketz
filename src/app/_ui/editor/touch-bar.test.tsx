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
import { createTypes, FRAGMENT } from "@/lib/pages/collab/state";
import { block, closeEditors, openEditor, p } from "./test-editor";
import { TouchBar } from "./touch-bar";

/** What is seen of the window. */
const view = Object.assign(new EventTarget(), {
  offsetLeft: 0,
  offsetTop: 0,
  width: 375,
  height: 800,
});

beforeEach(() => {
  Object.assign(view, { offsetTop: 0, height: 800 });
  vi.stubGlobal("visualViewport", view);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    800,
  );
  vi.spyOn(EditorView.prototype, "coordsAtPos").mockReturnValue({
    left: 20,
    right: 20,
    top: 100,
    bottom: 120,
  });
  for (const name of ["showPopover", "hidePopover"] as const) {
    HTMLElement.prototype[name] = () => {};
  }
});
afterEach(() => {
  cleanup();
  closeEditors();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(...content: object[]) {
  const opened = openEditor(content);
  opened.view.focus();
  render(<TouchBar editor={opened.editor} onNotice={opened.onNotice} />);
  return opened;
}
const bar = () => screen.queryByRole("toolbar", { name: "Seite bearbeiten" });
const tool = (name: string) => within(bar()!).getByRole("button", { name });
/** As a finger does it. The first event tells whether the focus stays where it is. */
function tap(element: HTMLElement) {
  const isFree = fireEvent.mouseDown(element);
  if (isFree) act(() => element.focus());
  fireEvent.click(element);
}
const sheet = (name: string) => screen.getByRole("dialog", { name });
const hasFocus = ({ view: { dom } }: ReturnType<typeof open>) =>
  document.activeElement === dom;

describe("the bar", () => {
  it("is there as long as somebody writes", () => {
    const editor = open(p("Text"));
    expect(bar()).toBeTruthy();
    act(() => editor.view.dom.blur());
    expect(bar()).toBeNull();
    act(() => editor.view.focus());
    expect(bar()).toBeTruthy();
    // Nothing else comes up beside selected text.
    act(() => editor.select("Text", "Text"));
    expect(screen.getAllByRole("toolbar")).toHaveLength(1);
  });

  it("turns and formats selected text without a sheet", () => {
    const editor = open(p("Ein Wort"));
    act(() => editor.select("Wort", "Wort"));
    expect(tool("Fett")).toBeTruthy();
    const menu = within(bar()!).getByRole("menu", {
      name: "Umwandeln in",
      hidden: true,
    });
    fireEvent.click(within(menu).getByText("Zitat"));
    expect(editor.outline()).toBe('quote(p("Ein Wort"))');
  });

  it("works on the text without taking the focus", () => {
    const editor = open(p("Eins"), p("Zwei"));
    act(() => editor.select("Zwei"));
    expect(tool("Rückgängig").getAttribute("aria-disabled")).toBe("true");
    expect(tool("Nach unten verschieben").getAttribute("aria-disabled")).toBe(
      "true",
    );
    tap(tool("Nach unten verschieben"));
    tap(tool("Nach oben verschieben"));
    expect(editor.outline()).toBe('p("Zwei") p("Eins")');
    expect(tool("Rückgängig").getAttribute("aria-disabled")).toBe("false");
    tap(tool("Rückgängig"));
    expect(editor.outline()).toBe('p("Eins") p("Zwei")');
    tap(tool("Wiederholen"));
    expect(editor.outline()).toBe('p("Zwei") p("Eins")');
    expect(hasFocus(editor)).toBe(true);
  });

  it("stands above the keyboard and the navigation, and keeps the cursor out from behind it", () => {
    const nav = document.body.appendChild(document.createElement("nav"));
    nav.dataset.appNav = "";
    nav.getBoundingClientRect = () => ({ top: 740 }) as DOMRect;
    const editor = open(p("Text"));
    const { style } = bar()!.parentElement!;
    expect(style.transform).toBe("translate(0px, 740px)");
    const margin = () => editor.view.someProp("scrollThreshold");
    expect(margin()).toMatchObject({ top: 0, bottom: 60 });

    const scroll = vi.spyOn(editor.view, "dispatch");
    Object.assign(view, { offsetTop: 40, height: 450 });
    act(() => void view.dispatchEvent(new Event("resize")));
    expect(style.transform).toBe("translate(0px, 490px)");
    expect(style.getPropertyValue("--below")).toBe("310px");
    expect(margin()).toMatchObject({ top: 40, bottom: -40 });
    expect(scroll.mock.calls[0]![0].scrolledIntoView).toBe(true);

    act(() => editor.view.dom.blur());
    expect(margin()).toMatchObject({ top: 0, bottom: 0 });
  });
});

describe("the sheets", () => {
  it("insert a block at the cursor and go on in it", () => {
    const editor = open(p("Eins"), p("Zwei"));
    act(() => editor.select("Eins"));
    tap(tool("Einfügen"));
    const dialog = sheet("Baustein einfügen");
    const all = within(dialog).getAllByRole("menuitem");
    expect(all).toHaveLength(29);
    const search = within(dialog).getByRole("searchbox", {
      name: "Baustein suchen",
    });
    fireEvent.change(search, { target: { value: "hinw" } });
    expect(within(dialog).getByRole("status").textContent).toBe("4 Bausteine");
    fireEvent.click(
      within(dialog).getByRole("menuitem", { name: "Information" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasFocus(editor)).toBe(true);
    editor.type("Neu");
    expect(editor.outline()).toBe(
      'p("Eins") callout[kind=note](p("Neu")) p("Zwei")',
    );
  });

  it("take the first block that was found with Enter", () => {
    const editor = open(p());
    tap(tool("Einfügen"));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "qqq" } });
    expect(screen.getByRole("status").textContent).toBe(
      "Kein Baustein gefunden",
    );
    fireEvent.keyDown(search, { key: "Enter" });
    expect(sheet("Baustein einfügen")).toBeTruthy();
    fireEvent.change(search, { target: { value: "h2" } });
    fireEvent.keyDown(search, { key: "Enter" });
    editor.type("x");
    expect(editor.outline()).toBe('h2("x")');
  });

  it("format the selection, as often as wanted, and lead back", () => {
    const editor = open(p("Ein Wort"));
    act(() => editor.select("Wort", "Wort"));
    tap(tool("Format"));
    const dialog = sheet("Format");
    const bold = within(dialog).getByRole("button", { name: "Fett" });
    fireEvent.click(bold);
    expect(bold.getAttribute("aria-pressed")).toBe("true");
    const colors = within(dialog).getByRole("menu", {
      name: "Farbe",
      hidden: true,
    });
    fireEvent.click(within(colors).getAllByText("Blau")[0]!);
    expect(hasFocus(editor)).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Fertig" }));
    expect(editor.outline()).toBe('p("Ein " "Wort"~color+bold)');
    expect(hasFocus(editor)).toBe(true);
    expect(editor.view.state.selection.toJSON()).toMatchObject({
      anchor: 5,
      head: 9,
    });
  });

  it("ask for the address of a link", () => {
    const editor = open(p("Text"));
    act(() => editor.select("Text", "Text"));
    tap(tool("Format"));
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    const input = within(sheet("Link")).getByRole("textbox", {
      name: "Adresse",
    });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "example.org" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(JSON.stringify(editor.page())).toContain("https://example.org");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasFocus(editor)).toBe(true);
  });

  it("offer everything that can be done with the block", () => {
    const editor = open(
      block("callout", "callout", { kind: "note" }, p("Text")),
    );
    act(() => editor.select("Text"));
    tap(tool("Baustein"));
    const choose = (name: string) =>
      fireEvent.click(screen.getByRole("menuitem", { name }));
    expect(sheet("Absatz")).toBeTruthy();
    choose("Umgebender Baustein: Information");
    choose("Art des Hinweises");
    expect(sheet("Art des Hinweises").contains(document.activeElement)).toBe(
      true,
    );
    choose("Zurück");
    choose("Art des Hinweises");
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Warnung" }));
    expect(editor.outline()).toBe('callout[kind=warning](p("Text"))');
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(hasFocus(editor)).toBe(true);
  });

  it("close without a change", () => {
    const editor = open(p("Text"));
    act(() => editor.select("Text"));
    for (const name of ["Einfügen", "Format", "Baustein"]) {
      tap(tool(name));
      fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(hasFocus(editor)).toBe(true);
    }
    expect(editor.outline()).toBe('p("Text")');
  });
});

describe("what others change", () => {
  /** As it comes from the service, with 30 pixels for each block. */
  function insertAbove({ doc, view: { dom } }: ReturnType<typeof open>) {
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getXmlFragment(FRAGMENT).insert(0, createTypes([p("Von oben")]));
    const topOf = (element: Element) =>
      [...dom.children].indexOf(element) * 30 - 40;
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const top = topOf(this);
        return { top, bottom: top + 30 } as DOMRect;
      },
    );
    vi.mocked(EditorView.prototype.coordsAtPos).mockImplementation(function (
      this: EditorView,
      pos,
    ) {
      const index = this.state.doc.resolve(pos).index(0);
      return { left: 20, right: 20, top: index * 30, bottom: index * 30 + 20 };
    });
    const scroll = vi.spyOn(window, "scrollBy").mockImplementation(() => {});
    act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other), "service"));
    return scroll;
  }

  it("leaves the cursor where it is on the screen", async () => {
    const editor = open(p("Eins"), p("Zwei"));
    await vi.waitFor(() => expect(editor.editor.isInitialized).toBe(true));
    act(() => editor.select("Zwei"));
    expect(insertAbove(editor)).toHaveBeenLastCalledWith(0, 30);
    editor.type("!");
    expect(editor.outline()).toBe('p("Von oben") p("Eins") p("!Zwei")');
  });

  it("leaves what is read where it is", async () => {
    const editor = open(p("Eins"), p("Zwei"));
    await vi.waitFor(() => expect(editor.editor.isInitialized).toBe(true));
    act(() => editor.view.dom.blur());
    expect(insertAbove(editor)).toHaveBeenLastCalledWith(0, 30);
  });
});
