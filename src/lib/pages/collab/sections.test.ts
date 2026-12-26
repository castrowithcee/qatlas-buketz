import { describe, expect, it } from "vitest";
import { findSection, listSections } from "../format/sections";
import type { UnknownNode } from "../format/types";
import { mergeWrite } from "./merge";
import { openPage, renderPage } from "./output";
import { prepareWrite, type PrepareInput } from "./prepare";
import type { Source } from "./source";
import {
  after,
  contentOf,
  findBlock,
  merged,
  pageOf,
  store,
  textOf,
  write,
} from "./test-page";

const id = (name: string) => name.padEnd(12, "0");
const block = (
  type: string,
  name: string,
  content: UnknownNode[],
  attrs: Record<string, unknown> = {},
): UnknownNode => ({ type, attrs: { id: id(name), ...attrs }, content });
const text = (value: string) => [{ type: "text", text: value }];
const p = (name: string, value: string) =>
  block("paragraph", name, text(value));
const h = (name: string, level: number, value: string) =>
  block("heading", name, text(value), { level });

const PAGE = store([
  p("intro", "Vorab"),
  h("one", 1, "Gleich"),
  p("a", "erster"),
  h("sub", 2, "Unter"),
  p("b", "zweiter"),
  h("two", 1, "Gleich"),
  p("c", "dritter"),
  block("columns", "cols", [
    block("column", "left", [h("incol", 2, "Spalte"), p("d", "links")]),
    block("column", "right", [p("e", "rechts")]),
  ]),
  block("details", "det", [
    { type: "detailsSummary", content: text("Mehr") },
    {
      type: "detailsContent",
      content: [h("indet", 3, "Innen"), p("f", "drin")],
    },
  ]),
  p("g", "danach"),
] as never);

/** The Markdown a client gets for a section. */
function read(source: Source, section: string) {
  const opened = openPage({ ...source, section });
  if (!opened.ok) throw new Error(opened.error.code);
  const out = renderPage({ page: opened.page, as: "markdown", titles: [] });
  if (!out.ok) throw new Error(out.error.code);
  return new TextDecoder().decode(out.text);
}
const texts = (source: Source) =>
  contentOf(pageOf(source)).map((node) => textOf(node));
const apply = (source: Source, input: Omit<PrepareInput, "base">) =>
  after(source, write({ base: source, ...input }).change!.update);

describe("sections", () => {
  it("end at the next heading of the same or a higher level, in their own list of blocks", () => {
    const page = pageOf(PAGE);
    expect(listSections(page).map(({ node }) => node.attrs!.id)).toEqual(
      ["one", "sub", "two", "incol", "indet"].map(id),
    );
    expect(findSection(page, "start")).toEqual({ path: [], from: 0, to: 1 });
    expect(findSection(page, id("one"))).toMatchObject({ from: 1, to: 5 });
    expect(findSection(page, id("sub"))).toMatchObject({ from: 3, to: 5 });
    expect(findSection(page, id("two"))).toMatchObject({ from: 5, to: 10 });
    expect(findSection(page, id("missing"))).toBeNull();
    expect(findSection(page, id("a"))).toBeNull();
    expect(read(PAGE, id("incol"))).toBe("## Spalte\n\nlinks\n");
    expect(read(PAGE, id("indet"))).toBe("### Innen\n\ndrin\n");
    expect(read(PAGE, "start")).toBe("Vorab\n");
  });

  it("lists the headings with their text, also two equal ones", () => {
    const opened = openPage(PAGE);
    if (!opened.ok) throw new Error();
    const out = renderPage({ page: opened.page, as: "outline", titles: [] });
    expect(out).toMatchObject({
      ok: true,
      headings: [
        { id: id("one"), level: 1, text: "Gleich" },
        { id: id("sub"), level: 2, text: "Unter" },
        { id: id("two"), level: 1, text: "Gleich" },
        { id: id("incol"), level: 2, text: "Spalte" },
        { id: id("indet"), level: 3, text: "Innen" },
      ],
    });
  });

  it("are replaced without a change to any other block, and keep their address", () => {
    const next = apply(PAGE, {
      section: id("sub"),
      markdown: "## Ganz anders benannt\n\nneu\n",
    });
    const [before, now] = [pageOf(PAGE), pageOf(next)];
    expect(findBlock(now, id("sub"))).toBeDefined();
    expect(textOf(findBlock(now, id("sub")))).toBe("Ganz anders benannt");
    for (const name of ["intro", "one", "a", "two", "c", "cols", "det", "g"]) {
      expect(findBlock(now, id(name))).toEqual(findBlock(before, id(name)));
    }
  });

  it("are replaced inside of a column", () => {
    const next = apply(PAGE, {
      section: id("incol"),
      markdown: "## Spalte\n\nanders\n",
    });
    expect(read(next, id("incol"))).toBe("## Spalte\n\nanders\n");
    expect(findBlock(pageOf(next), id("right"))).toEqual(
      findBlock(pageOf(PAGE), id("right")),
    );
  });

  it("keeps the old heading where it stands behind a new one", () => {
    const markdown = "# Davor\n\n# Gleich\n\ndritter\n";
    const prepared = write({ base: PAGE, section: id("two"), markdown });
    const now = pageOf(after(PAGE, prepared.change!.update));
    expect(textOf(findBlock(now, id("two")))).toBe("Gleich");
  });

  it("are unknown if the page does not have their heading", () => {
    expect(
      prepareWrite({ base: PAGE, section: id("x"), markdown: "" }),
    ).toEqual({ ok: false, error: { code: "unknown_section" } });
  });

  it("take changes of different sections at the same time", () => {
    const first = write({
      base: PAGE,
      section: id("sub"),
      markdown: "## Unter\n\nvon A\n\nmehr von A\n",
    });
    const second = write({
      base: PAGE,
      section: id("incol"),
      markdown: "## Spalte\n\nvon B\n",
    });
    const current = after(PAGE, first.change!.update);
    const result = merged(
      mergeWrite({
        current,
        plan: second.plan!,
        changedBlocks: first.change!.blocks,
      }),
    );
    expect(result.merged).toEqual([]);
    const both = after(current, result.change.update);
    expect(read(both, id("sub"))).toBe("## Unter\n\nvon A\n\nmehr von A\n");
    expect(read(both, id("incol"))).toBe("## Spalte\n\nvon B\n");
  });
});

describe("insertions", () => {
  it("go to either end or behind a block", () => {
    const insert = (position: string) =>
      texts(apply(PAGE, { position, markdown: "neu\n" }));
    const old = texts(PAGE);
    expect(insert("start")).toEqual(["neu", ...old]);
    expect(insert("end")).toEqual([...old, "neu"]);
    expect(insert(id("a"))).toEqual(old.toSpliced(3, 0, "neu"));
    const next = apply(PAGE, { position: id("d"), markdown: "neu\n" });
    expect(read(next, id("incol"))).toBe("## Spalte\n\nlinks\n\nneu\n");
  });

  it("are refused without such a block, or behind a part of another one", () => {
    const run = (position: string) =>
      prepareWrite({ base: PAGE, position, markdown: "neu" });
    expect(run(id("x"))).toEqual({
      ok: false,
      error: { code: "anchor_missing", blocks: [id("x")] },
    });
    expect(run(id("left"))).toEqual({
      ok: false,
      error: { code: "not_between_blocks" },
    });
  });

  it("conflict when the block in front of them is deleted meanwhile", () => {
    const insertion = write({ base: PAGE, position: id("a"), markdown: "neu" });
    const deletion = write({
      base: PAGE,
      section: id("one"),
      markdown: "# Gleich\n",
    });
    expect(
      mergeWrite({
        current: after(PAGE, deletion.change!.update),
        plan: insertion.plan!,
        changedBlocks: deletion.change!.blocks,
      }),
    ).toEqual({
      ok: false,
      error: { code: "block_conflict", blocks: [id("a")] },
    });
  });
});
