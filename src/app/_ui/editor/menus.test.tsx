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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { BlockMenu } from "./block-handle";
import { CalloutMenu } from "./callout-menu";
import { blockMenu, type MenuEntry } from "./block-menu";
import { applyChange } from "./change";
import { FormatBar } from "./format-bar";
import { SlashMenu } from "./slash-menu";
import {
  block,
  closeEditors,
  item,
  list,
  openEditor,
  p,
  table,
} from "./test-editor";

beforeEach(() => {
  // Neither places nor popovers exist in happy-dom.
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
  Element.prototype.scrollIntoView ??= () => {};
});
afterEach(() => {
  cleanup();
  closeEditors();
  vi.restoreAllMocks();
});

type Opened = ReturnType<typeof openEditor>;

function Tools({ editor }: Pick<Opened, "editor">) {
  return (
    <div>
      <BlockMenu editor={editor} />
      <SlashMenu editor={editor} />
      <CalloutMenu editor={editor} />
      <FormatBar editor={editor} onNotice={() => {}} />
    </div>
  );
}
function open(...content: object[]) {
  const opened = openEditor(content);
  opened.view.focus();
  render(<Tools editor={opened.editor} />);
  return opened;
}

describe("SlashMenu", () => {
  it("is a list of options that the text points to", () => {
    const editor = open(p());
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => editor.type("/üb"));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(6);
    expect(options[0]!.getAttribute("aria-selected")).toBe("true");
    expect(editor.view.dom.getAttribute("aria-activedescendant")).toBe(
      options[0]!.id,
    );
    expect(editor.view.dom.getAttribute("aria-controls")).toBe(
      screen.getByRole("listbox", { name: "Baustein einfügen" }).id,
    );
    expect(screen.getByRole("status").textContent).toContain("6 Bausteine");
    act(() => void editor.press("ArrowDown"));
    expect(options[1]!.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(options[2]!);
    expect(editor.outline()).toBe("h3()");
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => editor.type("/qqq"));
    expect(screen.getByRole("status").textContent).toBe(
      "Kein Baustein gefunden",
    );
  });
});

describe("FormatBar", () => {
  it("appears with a selection and shows what the text has", () => {
    const editor = open(p("Text"));
    expect(screen.queryByRole("toolbar")).toBeNull();
    act(() => editor.select("Text", "Text"));
    const bar = screen.getByRole("toolbar", { name: "Text formatieren" });
    const bold = within(bar).getByRole("button", { name: "Fett" });
    expect(bold.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(bold);
    expect(bold.getAttribute("aria-pressed")).toBe("true");
    const colors = within(bar).getByRole("menu", { name: "Farbe" });
    const menu = within(colors).getByRole("group", { name: "Hintergrund" });
    fireEvent.click(within(menu).getByText("Gelb"));
    expect(editor.outline()).toBe('p("Text"~color+bold)');
    act(() => void editor.editor.commands.setTextSelection(1));
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("is reached and left with the keyboard", () => {
    const editor = open(p("Text"));
    act(() => editor.select("Text", "Text"));
    fireEvent.keyDown(editor.view.dom, { key: "F10", altKey: true });
    const focused = () => document.activeElement!.getAttribute("aria-label");
    expect(document.activeElement!.textContent).toBe(
      "Umwandeln in, jetzt Text",
    );
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(focused()).toBe("Fett");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(focused()).toBe("Kursiv");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(focused()).toBe("Ausrichtung");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("is reached with a key that comes before the bar", () => {
    const editor = open(p("Text"));
    fireEvent.keyDown(editor.view.dom, { key: "F10", altKey: true });
    act(() => editor.select("Text", "Text"));
    expect(document.activeElement!.textContent).toBe(
      "Umwandeln in, jetzt Text",
    );
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    act(() => void editor.editor.commands.setTextSelection(1));
    act(() => editor.select("Text", "Text"));
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("asks for the address of a link and takes only an allowed one", () => {
    const editor = open(p("Text"));
    act(() => editor.select("Text", "Text"));
    act(() => void editor.press("k", { ctrlKey: true }));
    const input = screen.getByRole("textbox", { name: "Adresse" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toContain("geht nicht");
    expect(editor.outline()).toBe('p("Text")');
    fireEvent.change(input, { target: { value: "example.org" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(JSON.stringify(editor.page())).toContain("https://example.org");
    expect(screen.queryByRole("textbox", { name: "Adresse" })).toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
  });
});

describe("the icon of a callout", () => {
  const press = () =>
    act(() => {
      fireEvent.click(
        screen.getByRole("button", { name: /Art und Farbe ändern/ }),
      );
    });
  const choose = (name: string) =>
    fireEvent.click(screen.getByRole("menuitemradio", { name }));

  it("changes kind and colour and removes the callout", () => {
    const editor = open(
      block("callout", "callout", { kind: "note" }, p("Text")),
    );
    press();
    fireEvent.click(screen.getByRole("menuitem", { name: "Andere Farbe" }));
    choose("Himmelblau");
    expect(editor.outline()).toBe('callout[kind=note,color=sky](p("Text"))');
    press();
    choose("Warnung");
    expect(editor.outline()).toBe('callout[kind=warning](p("Text"))');
    press();
    fireEvent.click(screen.getByRole("menuitem", { name: "Löschen" }));
    expect(editor.outline()).not.toContain("callout");
  });
});

it("keeps the menu of a callout that somebody else changes", () => {
  const editor = open(block("callout", "callout", { kind: "note" }, p("Text")));
  act(() => {
    fireEvent.click(
      screen.getByRole("button", { name: /Art und Farbe ändern/ }),
    );
  });
  const { view } = editor;
  act(() => view.dispatch(view.state.tr.setNodeAttribute(0, "icon", "🚀")));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Kritisch" }));
  expect(editor.outline()).toBe('callout[kind=danger,icon=🚀](p("Text"))');
});

describe("the menu of a block", () => {
  const choose = (name: string) =>
    fireEvent.click(
      [...screen.getByRole("menu").children].find(
        (it) => it.textContent === name,
      )!,
    );

  it("opens with the keyboard, leads on and back, and ends in the text", () => {
    const editor = open(
      block("callout", "callout", { kind: "note" }, p("Text")),
    );
    act(() => editor.select("Text"));
    act(() => void editor.press("/", { ctrlKey: true }));
    expect(screen.getByRole("menu", { name: "Absatz" })).toBeTruthy();
    choose("Umgebender Baustein: Information");
    const menu = screen.getByRole("menu", { name: "Information" });
    choose("Art des Hinweises");
    expect(menu.contains(document.activeElement)).toBe(true);
    expect(document.activeElement!.textContent).toBe("Information");
    choose("Zurück");
    choose("Art des Hinweises");
    choose("Warnung");
    expect(editor.outline()).toBe('callout[kind=warning](p("Text"))');
    expect(screen.queryByRole("menu", { name: "Information" })).toBeNull();
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("offers for every block only what works", () => {
    const editor = openEditor([
      p("a"),
      list("bulletList", item("b"), item("c")),
      table(["d", "e"], ["f", "g"]),
      block(
        "columns",
        "cols",
        {},
        block("column", "one", {}, p("h")),
        block("column", "two", {}, p("i")),
      ),
      block("codeBlock", "code", {}, "j"),
    ]);
    let count = 0;
    const visit = (entries: MenuEntry[], at: string) => {
      for (const entry of entries) {
        if (entry.entries) visit(entry.entries(), at);
        if (!entry.change || entry.disabled) continue;
        const before = editor.page();
        const selection = editor.view.state.selection.toJSON();
        expect(applyChange(editor.view, entry.change), entry.id).toBe(true);
        // Fails for a page that is not valid.
        if (JSON.stringify(editor.page()) !== JSON.stringify(before)) {
          count++;
          editor.undo();
        }
        expect(editor.page()).toEqual(before);
        expect(selection).toBeTruthy();
        editor.select(at);
      }
    };
    for (const at of "abcdefghij") {
      for (const level of [0, 1, 2]) {
        editor.select(at);
        visit(blockMenu(editor.view.state, level)?.entries ?? [], at);
      }
    }
    expect(editor.onRefused).not.toHaveBeenCalled();
    expect(count).toBeGreaterThan(300);
  });
});

describe("a section that opens", () => {
  const details = block(
    "details",
    "a",
    {},
    block("detailsSummary", null, {}, "Titel"),
    block("detailsContent", null, {}, p("Inhalt")),
  );
  const isOpen = ({ element }: Opened) =>
    element.querySelector('[data-block="details"]')!.hasAttribute("data-open");

  it("is closed at first, and nothing of it is stored", () => {
    const editor = openEditor([details, p("x")]);
    const changed = vi.fn();
    editor.doc.on("update", changed);
    const button = editor.element.querySelector("button")!;
    expect(isOpen(editor)).toBe(false);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    expect(isOpen(editor)).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(changed).not.toHaveBeenCalled();
  });

  it("opens for the block that the address names", async () => {
    const seen = vi.spyOn(Element.prototype, "scrollIntoView");
    location.hash = "#block-bbbbbbbbbbbb";
    onTestFinished(() => void (location.hash = ""));
    const inside = block("detailsContent", null, {}, p("Ziel", "bbbbbbbbbbbb"));
    const editor = openEditor([
      block("details", "a", {}, details.content![0] as object, inside),
    ]);
    await new Promise((done) => requestAnimationFrame(done));
    expect(isOpen(editor)).toBe(true);
    expect((seen.mock.contexts[0] as Element).textContent).toBe("Ziel");
  });

  it("never hides the cursor", () => {
    const editor = openEditor([details, p("x")]);
    editor.select("Inhalt");
    expect(isOpen(editor)).toBe(true);
    editor.element.querySelector("button")!.click();
    expect(isOpen(editor)).toBe(false);
    expect(editor.view.state.selection.$from.parent.textContent).toBe("Titel");
    editor.press("Enter");
    expect(isOpen(editor)).toBe(true);
    editor.type("Der ");
    expect(editor.outline()).toContain('content(p("Der Inhalt"))');
    editor.select("Titel");
    editor.press("Enter", { ctrlKey: true });
    expect(isOpen(editor)).toBe(false);
    editor.type("!");
    expect(isOpen(editor)).toBe(true);
  });
});

it("goes through the grid of colours with the arrows", () => {
  const editor = open(block("callout", "callout", { kind: "note" }, p("Text")));
  act(() => {
    fireEvent.click(
      screen.getByRole("button", { name: /Art und Farbe ändern/ }),
    );
  });
  fireEvent.click(screen.getByRole("menuitem", { name: "Andere Farbe" }));
  expect(
    screen.getAllByRole("menuitemradio").filter((it) => it.dataset.tip),
  ).toHaveLength(20);
  const go = (key: string) => {
    fireEvent.keyDown(document.activeElement!, { key });
    return document.activeElement!.textContent;
  };
  screen.getByRole("menuitemradio", { name: "Farbe der Art" }).focus();
  expect(go("ArrowRight")).toBe("Farbe der Art");
  expect(go("ArrowDown")).toBe("AGrau");
  expect(go("ArrowRight")).toBe("ABraun");
  expect(go("ArrowDown")).toBe("AGelb");
  expect(go("ArrowUp")).toBe("ABraun");
  expect(go("ArrowUp")).toBe("Farbe der Art");
  expect(go("End")).toBe("ARosé");
  expect(go("ArrowDown")).toBe("Zurück");
  expect(editor.outline()).toBe('callout[kind=note](p("Text"))');
});
