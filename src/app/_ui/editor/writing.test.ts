// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { canonical } from "@/lib/pages/format/canonical";
import { pageToMarkdown } from "@/lib/pages/format/write";
import { CATALOG } from "./catalog";
import {
  alignText,
  linkIn,
  markIn,
  setLink,
  setTextColor,
  toAddress,
  toggleMark,
} from "./marks";
import {
  chooseSlashBlock,
  closeSlashMenu,
  SLASH_MENU_ID,
  slashKey,
} from "./slash-state";
import {
  block,
  closeEditors,
  item,
  list,
  FILES,
  openEditor,
  p,
  table,
  text,
} from "./test-editor";

afterEach(closeEditors);

const menu = ({ view }: ReturnType<typeof openEditor>) =>
  slashKey.getState(view.state);
/** What is written into an empty page becomes this. */
const written = (value: string) => {
  const editor = openEditor([p()]);
  editor.type(value);
  return editor.outline();
};

describe("the slash menu", () => {
  it("offers every block and puts each into an empty page", () => {
    for (const { id, label } of CATALOG) {
      const editor = openEditor([p()], undefined, undefined, FILES);
      editor.type("/");
      expect(menu(editor)!.blocks).toHaveLength(CATALOG.length);
      editor.type(label.toLowerCase());
      expect(menu(editor)!.blocks[0]!.id).toBe(id);
      editor.press("Enter");
      expect(menu(editor)).toBeNull();
      editor.type("x");
      const outline = editor.outline();
      expect(outline).not.toContain("/");
      // A reference goes on as the search for its target.
      expect(outline).toContain(id === "reference" ? '"[[x"' : '"x"');
      if (id === "columns") {
        expect(outline).toBe('columns(column(p("x")) column(p())) p()');
      } else if (id === "horizontalRule") expect(outline).toBe('hr() p("x")');
      else if (id === "heading3") expect(outline).toBe('h3("x")');
      closeEditors();
    }
  });

  it("keeps the line for its word beside the charts", () => {
    const editor = openEditor([p()], undefined, undefined, FILES, undefined, {
      canEmbed: true,
    });
    editor.type("/linie");
    expect(menu(editor)!.blocks[0]!.id).toBe("horizontalRule");
  });

  it("offers no file where none can be attached", () => {
    const editor = openEditor([p()]);
    editor.type("/");
    const offered = menu(editor)!.blocks.map(({ id }) => id);
    expect(offered).toEqual(
      CATALOG.map(({ id }) => id).filter((id) => id !== "file"),
    );
  });

  it.each([
    ["board", ["board"]],
    ["base", ["base", "newBase"]],
    ["portal", ["app"]],
    ["diagramm", ["chart", "board"]],
    ["kennzahl", ["figure"]],
    ["formular", ["form"]],
    ["knopf", ["button"]],
  ])("offers no %s where none can be embedded", (name, blocks) => {
    const offered = (canEmbed: boolean) => {
      const editor = openEditor([p()], undefined, undefined, FILES, undefined, {
        canEmbed,
      });
      editor.type(`/${name}`);
      return menu(editor)!.blocks.map(({ id }) => id);
    };
    expect(offered(true)).toEqual(blocks);
    expect(offered(false)).toEqual([]);
  });

  it("opens at the beginning of a word only, and not where no block can be", () => {
    const opens = (content: object, at: string) => {
      const editor = openEditor([content]);
      editor.editor.commands.setTextSelection(editor.placeOf(at) + at.length);
      editor.type("/");
      return menu(editor) !== null;
    };
    expect(opens(p("Text "), "Text ")).toBe(true);
    expect(opens(p("und"), "und")).toBe(false);
    expect(opens(block("codeBlock", "a", {}, "x "), "x ")).toBe(false);
    expect(opens(table(["x "], ["b"]), "x ")).toBe(false);
    expect(opens(block("paragraph", "a", {}, text("x ", "code")), "x ")).toBe(
      false,
    );
  });

  it("is used with the keyboard and says where it stands", () => {
    const editor = openEditor([p()]);
    editor.type("/li");
    const { dom } = editor.view;
    const active = () => dom.getAttribute("aria-activedescendant");
    expect(dom.getAttribute("aria-controls")).toBe(SLASH_MENU_ID);
    expect(active()).toBe(`${SLASH_MENU_ID}-0`);
    editor.press("ArrowDown");
    expect(active()).toBe(`${SLASH_MENU_ID}-1`);
    editor.press("ArrowUp");
    editor.press("ArrowUp");
    const { blocks, index } = menu(editor)!;
    expect(index).toBe(blocks.length - 1);
    editor.press("Escape");
    expect(dom.hasAttribute("aria-controls")).toBe(false);
    editor.type("st");
    expect(menu(editor)).toBeNull();
    expect(editor.outline()).toBe('p("/list")');
  });

  it("ends with a text that is no search", () => {
    const editor = openEditor([p()]);
    editor.type("/xyz");
    expect(menu(editor)!.blocks).toHaveLength(0);
    expect(editor.press("Enter")).toBe(true);
    expect(editor.page()).toHaveLength(2);
    editor.type("/ 2");
    expect(menu(editor)).toBeNull();
    editor.type(" /zitat");
    closeSlashMenu(editor.view);
    expect(chooseSlashBlock(editor.view)).toBe(false);
  });

  it("goes on when somebody else writes on the page", () => {
    const editor = openEditor([p("oben"), p("unten ")]);
    editor.editor.commands.setTextSelection(editor.placeOf("unten") + 6);
    editor.type("/zi");
    const fragment = editor.doc.getXmlFragment("default");
    editor.doc.transact(() => fragment.delete(0, 1), "other");
    expect(menu(editor)?.query).toBe("zi");
    // The first one turns the line into a quote.
    editor.press("ArrowDown");
    editor.press("Tab");
    expect(editor.outline()).toBe('p("unten ") quote(p())');
  });

  it("puts a block behind a text, inside of the same item", () => {
    const editor = openEditor([list("bulletList", item("a "), item("b"))]);
    editor.editor.commands.setTextSelection(editor.placeOf("a ") + 2);
    editor.type("/code");
    editor.press("ArrowDown");
    editor.press("Enter");
    editor.type("x");
    expect(editor.outline()).toBe('ul(li(p("a ") code("x")) li(p("b")))');
    editor.undo();
    editor.undo();
    expect(editor.outline()).toContain('p("a /code")');
  });
});

describe("the keyboard alone", () => {
  it("is enough for a page with every block", () => {
    const editor = openEditor([p("Anfang.")]);
    editor.editor.commands.focus("end");
    const leave = () => editor.press("Enter", { ctrlKey: true });
    editor.type("\n# Titel\nEin ");
    editor.press("b", { ctrlKey: true });
    editor.type("fettes");
    editor.press("b", { ctrlKey: true });
    editor.type(" Wort.\n- Punkt\n\n1. Erstens\n\n[ ] Offen\n\n> Zitat\n\n");
    editor.type("```js\nx = 1");
    leave();
    editor.type("/tabelle\nA");
    editor.press("Tab");
    editor.type("B");
    editor.press("Tab");
    editor.type("1");
    editor.press("Tab");
    editor.type("2");
    leave();
    editor.type("/hinweis\nAchtung");
    leave();
    editor.type("/aufklappbar\nMehr\nInhalt");
    leave();
    editor.type("/spalten\nlinks");
    leave();
    editor.type("/trenner\nEnde.");
    const page = {
      formatVersion: 1,
      type: "doc" as const,
      content: editor.page(),
    };
    const markdown = pageToMarkdown(page).replace(/#[a-z0-9]{12}/g, "#id");
    expect(markdown).toBe(`Anfang.

# Titel

Ein **fettes** Wort.

- Punkt

1. Erstens

- [ ] Offen

> Zitat

\`\`\`js
x = 1
\`\`\`

| A | B |
| --- | --- |
| 1 | 2 |

:::callout{#id kind="note"}
Achtung
:::

:::details[Mehr]{#id}
Inhalt
:::

::::columns{#id}
:::column
links
:::

:::column
::blank
:::
::::

---

Ende.
`);
  });
});

describe("Markdown as it is typed", () => {
  it.each([
    ["# a", 'h1("a")'],
    ["###### a", 'h6("a")'],
    ["- a\nb", 'ul(li(p("a")) li(p("b")))'],
    ["* a", 'ul(li(p("a")))'],
    ["1. a", 'ol(li(p("a")))'],
    ["7) a", 'ol[start=7](li(p("a")))'],
    ["[ ] a", 'tasks(task(p("a")))'],
    ["[x] a", 'tasks(task[checked=true](p("a")))'],
    ["- [ ] a\nb", 'tasks(task(p("a")) task(p("b")))'],
    ["> a", 'quote(p("a"))'],
    ["```ts\na", 'code[language=ts]("a") p()'],
    ["---a", 'hr() p("a")'],
    ["*** a", 'hr() p("a")'],
    ["| a | b |\nc", 'table(tr(th("a") th("b")) tr(td("c") td())) p()'],
    [":::callout tip\na", 'callout[kind=tip](p("a"))'],
    [":::details[Mehr]\n\na", 'details(title("Mehr") content(p("a"))) p()'],
    [":::columns\na", 'columns(column(p("a")) column(p())) p()'],
  ])("%j becomes a block", (value, outline) => {
    expect(written(value)).toBe(outline);
  });

  it.each([
    ["ein **fettes** x", 'p("ein " "fettes"~bold " x")'],
    ["ein __fettes__ x", 'p("ein " "fettes"~bold " x")'],
    ["ein *k* x", 'p("ein " "k"~italic " x")'],
    ["ein _k_ x", 'p("ein " "k"~italic " x")'],
    ["ein ~~d~~ x", 'p("ein " "d"~strike " x")'],
    ["ein `c` x", 'p("ein " "c"~code " x")'],
    ["ein :u[u] x", 'p("ein " "u"~underline " x")'],
    ["`**c**` x", 'p("**c**"~code " x")'],
    ["**a *b* c**", 'p("a "~bold "b"~bold+italic " c"~bold)'],
    ["[hier](https://a.de) x", 'p("hier"~link " x")'],
  ])("%j becomes a mark", (value, outline) => {
    expect(written(value)).toBe(outline);
  });

  it.each([
    "2*3*4",
    "snake_case_name",
    "a ** b **",
    "[x](javascript:alert)",
    "`**a**",
    "C# ",
  ])("%j stays what it is", (value) => {
    expect(written(value)).toBe(`p(${JSON.stringify(value)})`);
  });

  it("marks an object in the text, too", () => {
    const reference = {
      type: "reference",
      attrs: { kind: "page", target: "page-1" },
    };
    const editor = openEditor([
      block("paragraph", "a", {}, "**x ", reference, " y*"),
    ]);
    editor.editor.commands.setTextSelection(editor.placeOf(" y*") + 3);
    editor.type("*");
    expect(editor.page()[0]!.content).toEqual([
      text("x ", "bold"),
      { ...reference, marks: [{ type: "bold" }] },
      text(" y", "bold"),
    ]);
  });

  it("is taken back with one step, or with Backspace", () => {
    const editor = openEditor([p()]);
    editor.type("## ");
    expect(editor.outline()).toBe("h2()");
    editor.press("Backspace");
    expect(editor.outline()).toBe('p("## ")');
    const other = openEditor([p()]);
    other.type("## ");
    other.undo();
    expect(other.outline()).toBe('p("##")');
  });

  it("means itself in code, in cells and behind a bullet", () => {
    const cell = openEditor([table(["a"], ["b"])]);
    cell.select("b");
    cell.type("# - ");
    expect(cell.outline()).toContain('td("# - b")');
    const inItem = openEditor([list("bulletList", item("a"))]);
    inItem.select("a");
    inItem.type("# ");
    expect(inItem.outline()).toBe('ul(li(p("# a")))');
  });

  it("goes on with a list right before", () => {
    const editor = openEditor([list("bulletList", item("a")), p()]);
    editor.editor.commands.focus("end");
    editor.type("- b");
    expect(editor.outline()).toBe('ul(li(p("a")) li(p("b")))');
  });
});

describe("marks", () => {
  const reference = {
    type: "reference",
    attrs: { kind: "page", target: "page-1" },
  };
  const open = () => {
    const editor = openEditor([
      block("paragraph", "a", {}, "eins ", reference, " zwei"),
    ]);
    editor.select("eins", "zwei");
    return editor;
  };

  it("cover text and what stands in it, and go away again", () => {
    const editor = open();
    const before = editor.page();
    editor.press("b", { ctrlKey: true });
    editor.apply(toggleMark("code"));
    editor.apply(setTextColor("text", "red"));
    editor.apply(setTextColor("background", "blue"));
    const content = editor.page()[0]!.content as { marks: object[] }[];
    const color = { type: "color", attrs: { text: "red", background: "blue" } };
    for (const { marks } of content) {
      expect(marks).toEqual([color, { type: "bold" }, { type: "code" }]);
    }
    expect(canonical(editor.page())).toEqual(editor.page());
    expect(markIn(editor.view.state, "bold")).toEqual({});
    editor.apply(toggleMark("bold"));
    editor.apply(toggleMark("code"));
    editor.apply(setTextColor("text", null));
    editor.apply(setTextColor("background", null));
    expect(editor.page()).toEqual(before);
  });

  it("are for what is written next without a selection", () => {
    const editor = openEditor([p()]);
    editor.apply(toggleMark("bold"));
    editor.type("a");
    editor.apply(toggleMark("bold"));
    editor.type("b");
    expect(editor.outline()).toBe('p("a"~bold "b")');
  });

  it("make a link only of an allowed address, and change the whole link", () => {
    const editor = open();
    expect(editor.apply(setLink("javascript:alert(1)"))).toBe(false);
    editor.apply(setLink("https://a.de"));
    editor.editor.commands.setTextSelection(3);
    expect(linkIn(editor.view.state)).toBe("https://a.de");
    editor.apply(setLink("https://b.de"));
    expect(JSON.stringify(editor.page()).match(/https:..b.de/g)).toHaveLength(
      3,
    );
    editor.apply(setLink(null));
    expect(JSON.stringify(editor.page())).not.toContain("link");
    const empty = openEditor([p()]);
    empty.apply(setLink("https://a.de"));
    empty.type(" x");
    expect(empty.outline()).toBe('p("https://a.de"~link " x")');
  });

  it("understand an address as it is usually written", () => {
    expect(toAddress(" example.org/a?b=1 ")).toBe("https://example.org/a?b=1");
    expect(toAddress("anna@example.org")).toBe("mailto:anna@example.org");
    expect(toAddress("/w/seite")).toBe("/w/seite");
    for (const wrong of ["", "wort", "javascript:alert(1)", "//evil.example"]) {
      expect(toAddress(wrong)).toBeNull();
    }
  });

  it("align paragraphs and cells", () => {
    const editor = openEditor([p("a"), table(["b"], ["c"])]);
    editor.select("a", "b");
    editor.apply(alignText("center"));
    expect(editor.outline()).toBe(
      'p[align=center]("a") table(tr(th[align=center]("b")) tr(td("c")))',
    );
  });
});
