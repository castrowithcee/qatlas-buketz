// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createTypes, FRAGMENT, readState } from "@/lib/pages/collab/state";
import { canonical } from "@/lib/pages/format/canonical";
import { assignBlockIds } from "@/lib/pages/format/ids";
import { createRandom, randomPage } from "@/lib/pages/format/random-page";
import { markdownToPage } from "@/lib/pages/format/read";
import type { UnknownNode } from "@/lib/pages/format/types";
import { pageToMarkdown } from "@/lib/pages/format/write";
import { blockMenu } from "./block-menu";
import { createPageEditor } from "./create-editor";
import { slashKey } from "./slash-state";
import { block, closeEditors, openEditor, p } from "./test-editor";
import { textLength } from "./text-limit";
import { PageTitles } from "./titles";

afterEach(closeEditors);

const PAGE_ONLY = ["callout", "details", "columns"];
const open = (content: unknown[], maxLength = 100_000) =>
  openEditor(content, undefined, maxLength);
/** Of a text that was read, as the service has it. */
function blocksOf(markdown: string): UnknownNode[] {
  const read = markdownToPage(markdown, "text");
  if (!read.ok) throw new Error(read.error.code);
  return (assignBlockIds(read.page).content ?? []) as UnknownNode[];
}

describe("the editor of a description", () => {
  it("changes nothing when it is only opened", () => {
    const random = Array.from({ length: 40 }, (_, seed) =>
      canonical(randomPage(createRandom(seed), "text")),
    );
    const written = blocksOf(
      "| A | B |\n|---|---|\n| 1 | 2 |\n\n- [x] fertig\n\n<b>roh</b>\n\n:::callout\nText\n:::\n",
    );
    for (const content of [
      [],
      written,
      ...random.map((page) => page.content ?? []),
    ]) {
      const doc = new Y.Doc();
      doc
        .getXmlFragment(FRAGMENT)
        .insert(0, createTypes(content as UnknownNode[]));
      const before = readState(doc, 1).page;
      const changed = vi.fn();
      const onUnknown = vi.fn();
      doc.on("update", changed);
      const editor = createPageEditor({
        element: document.createElement("div"),
        document: doc,
        schema: "text",
        titles: new PageTitles(async () => []),
        onRefused: vi.fn(),
        onUnknown,
        onChange: () => {},
      });
      editor.view.dispatch(editor.state.tr);
      editor.destroy();
      expect(onUnknown).not.toHaveBeenCalled();
      expect(changed).not.toHaveBeenCalled();
      expect(readState(doc, 1).page).toEqual(before);
    }
  });

  it("says so and keeps everything when there is a block that it does not have", () => {
    const doc = new Y.Doc();
    const callout = block("callout", "a", { kind: "note" }, p("Kasten"));
    doc.getXmlFragment(FRAGMENT).insert(0, createTypes([callout, p("Text")]));
    const changed = vi.fn();
    const onUnknown = vi.fn();
    doc.on("update", changed);
    const editor = createPageEditor({
      element: document.createElement("div"),
      document: doc,
      schema: "text",
      titles: new PageTitles(async () => []),
      onRefused: vi.fn(),
      onUnknown,
      onChange: () => {},
    });
    editor.destroy();
    expect(onUnknown).toHaveBeenCalledWith(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it("offers only what a description can hold", () => {
    const editor = open([p()]);
    editor.type("/");
    const { blocks } = slashKey.getState(editor.view.state)!;
    const ids = blocks.map(({ id }) => id);
    expect(ids).toContain("table");
    expect(ids).toContain("taskList");
    expect(ids.filter((id) => PAGE_ONLY.includes(id))).toEqual([]);

    const convert = blockMenu(open([p("Text")]).view.state)!.entries.find(
      ({ id }) => id === "convert",
    )!.entries!();
    expect(convert.length).toBeGreaterThan(5);
    expect(convert.filter(({ id }) => PAGE_ONLY.includes(id.slice(8)))).toEqual(
      [],
    );
  });

  it("leaves the notation of the others as text", () => {
    for (const type of PAGE_ONLY) {
      const editor = open([p()]);
      editor.type(`:::${type}\nx`);
      expect(editor.outline()).toBe(`p(":::${type}") p("x")`);
    }
  });

  it("takes only the text of blocks it does not have from the clipboard", async () => {
    const source = openEditor([
      block("callout", "a", { kind: "note" }, p("Kasten")),
      block(
        "columns",
        "b",
        {},
        ...["eins", "zwei"].map((it) => ({
          type: "column",
          content: [p(it)],
        })),
      ),
    ]);
    source.editor.commands.selectAll();
    const { html } = source.copy();
    const editor = open([p()]);
    editor.paste({ html });
    await vi.waitFor(() => expect(editor.outline()).toContain("zwei"));
    expect(editor.outline()).toContain("Kasten");
    expect(editor.outline()).not.toMatch(/callout|column/);
    expect(editor.onNotice).toHaveBeenCalledWith(
      expect.stringContaining("nicht bekannt"),
    );

    const other = open([p()]);
    other.paste({ text: "# Titel\n\n:::callout\nText\n:::\n\n- [ ] offen" });
    await vi.waitFor(() => expect(other.outline()).toContain("tasks("));
    expect(other.outline()).toContain(":::callout");
    expect(other.outline()).not.toContain("callout(");
  });

  it("measures blocks of every kind while they are new", () => {
    const editor = open([p()]);
    editor.type("Eins\n# Titel\n- Punkt\n\n[ ] Haken\n\n> Zitat\n\n");
    editor.type("```js\nx");
    editor.press("Enter", { ctrlKey: true });
    editor.type("| A | B |\n1");
    expect(editor.outline()).toBe(
      'p("Eins") h1("Titel") ul(li(p("Punkt"))) tasks(task(p("Haken"))) quote(p("Zitat")) code[language=js]("x") table(tr(th("A") th("B")) tr(td("1") td())) p()',
    );
    const markdown = pageToMarkdown({
      formatVersion: 1,
      type: "doc",
      content: editor.page(),
    } as never);
    expect(textLength(editor.view.state.doc)).toBe(markdown.length);
  });

  it("refuses what would be too long as Markdown, but not to make it shorter", () => {
    const content = blocksOf("# Titel\n\n**Fett** und \\* Stern\n\n- a\n- b\n");
    const page = { formatVersion: 1, type: "doc", content } as never;
    const editor = open(content, 45);
    const { length } = pageToMarkdown(page);
    expect(textLength(editor.view.state.doc)).toBe(length);
    editor.select("a");
    editor.type("x".repeat(60));
    expect(textLength(editor.view.state.doc)).toBe(45);
    expect(editor.onRefused).toHaveBeenLastCalledWith("text_too_long");

    const long = open([p("x".repeat(60))], 45);
    long.select("x");
    long.type("y");
    expect(long.view.state.doc.textContent).toHaveLength(60);
    long.editor.commands.deleteRange({ from: 1, to: 5 });
    expect(long.view.state.doc.textContent).toHaveLength(56);
  });
});
