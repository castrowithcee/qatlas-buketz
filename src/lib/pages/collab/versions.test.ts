import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { canonical } from "../format/canonical";
import { examplePage } from "../format/example-page";
import { pageToHtml } from "../format/html";
import { createRandom, randomPage } from "../format/random-page";
import { FORMAT_VERSION, type Page, type UnknownNode } from "../format/types";
import { pageToMarkdown } from "../format/write";
import {
  comparePages,
  type CompareInput,
  type ComparisonRow,
  type PageComparison,
} from "./compare";
import { mergeWrite } from "./merge";
import { openPage, type StoredPage } from "./output";
import { prepareRestore } from "./restore";
import type { Source } from "./source";
import {
  after,
  findBlock,
  merged,
  nodesIn,
  pageOf,
  store,
  textOf,
  write,
} from "./test-page";

const id = (name: string) => name.padEnd(12, "0");
const text = (value: string, mark?: string): UnknownNode => ({
  type: "text",
  text: value,
  ...(mark && { marks: [{ type: mark }] }),
});
const block = (
  type: string,
  name: string,
  content?: UnknownNode[],
  attrs = {},
): UnknownNode => ({
  type,
  attrs: { id: id(name), ...attrs },
  ...(content && { content }),
});
const paragraph = (name: string, value: string, attrs = {}) =>
  block("paragraph", name, [text(value)], attrs);
const versionOf = (content: UnknownNode[] | Page["content"]): StoredPage => ({
  json: JSON.stringify(pageOf(store(content))),
});
const legacy = (markdown: string): Source => ({
  format: 0,
  pageId: "page-1",
  markdown,
});

type Changed = Extract<ComparisonRow, { id: string | null }>;
const isChanged = (row: ComparisonRow): row is Changed => "id" in row;
function compare(
  from: Source | StoredPage,
  to: Source | StoredPage,
  input: Partial<CompareInput> = {},
) {
  const open = (source: Source | StoredPage) => {
    const opened = openPage(source);
    if (!opened.ok) throw new Error(opened.error.code);
    return { page: opened.page, isMarkdown: "markdown" in source };
  };
  const bytes = comparePages({
    from: {
      number: 1,
      title: "Titel",
      labels: [],
      type: "t-1",
      customFields: {},
    },
    to: {
      number: 2,
      title: "Titel",
      labels: [],
      type: "t-1",
      customFields: {},
    },
    before: open(from),
    after: open(to),
    titles: [],
    unchanged: false,
    embedded: false,
    ...input,
  });
  const result = JSON.parse(new TextDecoder().decode(bytes)) as PageComparison;
  const rows = result.rows.filter(isChanged);
  /** Every block that is named, with what happened to it. */
  const told = rows.flatMap(({ blocks }) =>
    blocks.map((it) => [
      it.id,
      it.change.join(" "),
      ...it.differs,
      ...it.attributes,
    ]),
  );
  return { ...result, changed: rows, told };
}

/** 2,000 blocks. Another seed gives the same blocks with other words. */
const rewritten = (seed: number) =>
  Array.from({ length: 2_000 }, (_, index) => {
    const random = createRandom(seed + index);
    const word = () => `w${Math.floor(random() * 1e6)}`;
    return paragraph(`p${index}x`, Array.from({ length: 150 }, word).join(" "));
  });

describe("comparing two versions", () => {
  it("tells new, removed, moved and changed blocks and folds the rest", () => {
    const [a, b, c, d, e, f] = ["a", "b", "c", "d", "e", "f"].map((name) =>
      paragraph(name, `Absatz ${name}`),
    ) as [
      UnknownNode,
      UnknownNode,
      UnknownNode,
      UnknownNode,
      UnknownNode,
      UnknownNode,
    ];
    const { rows, told } = compare(
      versionOf([a, b, c, d, e]),
      versionOf([d, a, b, paragraph("e", "Absatz ganz e"), f]),
    );
    expect(
      rows.map((row) => (isChanged(row) ? [row.change, row.id] : row.count)),
    ).toEqual([
      ["moved", id("d")],
      2,
      ["removed", id("c")],
      ["moved", id("d")],
      ["changed", id("e")],
      ["added", id("f")],
    ]);
    expect(told).toEqual([
      [id("d"), "moved"],
      [id("c"), "removed"],
      [id("e"), "changed", "text"],
      [id("f"), "added"],
    ]);
    expect(rows.at(-2)).toMatchObject({
      before: '<p data-change="changed">Absatz e</p>',
      after: '<p data-change="changed">Absatz <ins>ganz </ins>e</p>',
    });
    expect(rows[0]).toMatchObject({ before: null });
    expect(rows[3]).toMatchObject({ after: null });
  });

  it("compares texts in whole words and tells marks and attributes apart", () => {
    const { changed, told } = compare(
      versionOf([
        paragraph("a", "Die Achtung bleibt"),
        paragraph("b", "ein Wort ist fett"),
        paragraph("c", "wird rot"),
      ]),
      versionOf([
        paragraph("a", "Die Achtsamkeit bleibt"),
        block("paragraph", "b", [text("ein Wort ist "), text("fett", "bold")]),
        paragraph("c", "wird rot", { color: "red" }),
      ]),
    );
    expect(changed.map(({ before }) => before)).toEqual([
      '<p data-change="changed">Die <del>Achtung</del> bleibt</p>',
      '<p data-change="changed">ein Wort ist <span data-change="formatted">fett</span></p>',
      '<p data-change="changed">wird rot</p>',
    ]);
    expect(changed.map(({ after }) => after)).toEqual([
      '<p data-change="changed">Die <ins>Achtsamkeit</ins> bleibt</p>',
      '<p data-change="changed">ein Wort ist <span data-change="formatted"><strong>fett</strong></span></p>',
      '<p data-color="red" data-change="changed">wird rot</p>',
    ]);
    expect(told).toEqual([
      [id("a"), "changed", "text"],
      [id("b"), "changed", "format"],
      [id("c"), "changed", "attributes", "color"],
    ]);
  });

  it("looks into containers, tables and code", () => {
    const cell = (value: string, attrs = {}) => ({
      type: "tableCell",
      ...(Object.keys(attrs).length > 0 && { attrs }),
      content: [text(value)],
    });
    const { changed, told } = compare(
      versionOf([
        block(
          "callout",
          "box",
          [paragraph("a", "eins"), paragraph("b", "zwei")],
          { kind: "tip" },
        ),
        block("callout", "same", [paragraph("s", "gleich")], { kind: "tip" }),
        block("table", "t", [
          block("tableRow", "r", [cell("x"), cell("y")]),
          block("tableRow", "q", [cell("x"), cell("y")]),
        ]),
        block("codeBlock", "k", [text("let a = 1;")]),
        block("details", "d", [
          { type: "detailsSummary", content: [text("Mehr")] },
          { type: "detailsContent", content: [paragraph("i", "innen")] },
        ]),
        paragraph("z", "Ende"),
      ]),
      versionOf([
        block("callout", "box", [paragraph("a", "eins neu")], { kind: "tip" }),
        block("callout", "same", [paragraph("s", "gleich")], { kind: "tip" }),
        block("table", "t", [
          block("tableRow", "r", [cell("x"), cell("neu"), cell("y")]),
          block("tableRow", "q", [
            cell("x neu"),
            cell("y", { align: "right" }),
          ]),
        ]),
        block("codeBlock", "k", [text("let a = 2;")]),
        block("details", "d", [
          { type: "detailsSummary", content: [text("Mehr davon")] },
          {
            type: "detailsContent",
            content: [paragraph("i", "innen"), paragraph("b", "zwei")],
          },
        ]),
        block("heading", "z", [text("Ende")], { level: 2 }),
      ]),
    );
    expect(told).toEqual([
      [id("a"), "changed", "text"],
      [id("r"), "changed", "content"],
      [id("q"), "changed", "text", "attributes", "align"],
      [id("k"), "changed", "text"],
      [id("d"), "changed", "text"],
      [id("b"), "moved"],
      [id("z"), "changed", "type", "attributes", "level"],
    ]);
    expect(changed.map(({ id: it, change }) => [it, change])).toEqual(
      ["box", "t", "k", "d", "z"].map((name) => [id(name), "changed"]),
    );
    expect(changed[0]!.before).toContain('<p data-change="moved">zwei</p>');
    expect(changed[1]!.after).toContain('<td data-change="added">neu</td>');
    expect(changed[1]!.after).toContain(
      '<td data-align="right" data-change="changed">y</td>',
    );
    expect(changed[2]!.after).toContain("let a = <ins>2</ins>;");
    expect(changed[3]!.after).toContain(
      "<summary>Mehr<ins> davon</ins></summary>",
    );
  });

  it("compares what stands in unknown blocks, also without an ID", () => {
    const poll = (votes: number, attrs = {}) => ({
      type: "poll",
      attrs: { votes, ...attrs },
    });
    const { told } = compare(
      versionOf([poll(1, { id: id("p") }), poll(3), poll(4)]),
      versionOf([poll(2, { id: id("p") }), poll(4), poll(5)]),
    );
    expect(told).toEqual([
      [id("p"), "changed", "attributes", "votes"],
      [null, "removed"],
      [null, "added"],
    ]);
  });

  it("compares the title and shows only objects it is told of", () => {
    const reference = (target: string) =>
      block("paragraph", "a", [
        { type: "reference", attrs: { kind: "task", target } },
      ]);
    const { title, changed, told } = compare(
      versionOf([reference("t-1")]),
      versionOf([reference("t-2")]),
      {
        from: {
          number: 1,
          title: "Alter Plan",
          labels: [],
          type: "t-1",
          customFields: {},
        },
        titles: [{ kind: "task", id: "t-1", title: "Angebot" }],
      },
    );
    expect(title).toEqual([
      { change: "removed", text: "Alter Plan" },
      { change: "added", text: "Titel" },
    ]);
    expect(told).toEqual([[id("a"), "changed", "text"]]);
    expect(changed[0]!.before).toContain("Angebot");
    expect(changed[0]!.after).toContain("Keine Berechtigung");
    expect(JSON.stringify(changed)).not.toContain("t-2");
  });

  it("finds the blocks of a version in Markdown by their content", () => {
    const old = "# Alt\n\nerster Text hier\n\n- eins\n- zwei\n";
    const now = "neu davor\n\n# Alt\n\nerster Text dort\n\n- eins\n- zwei\n";
    const expected = [
      ["added", null],
      ["changed", "text"],
    ];
    const summary = ({ told }: ReturnType<typeof compare>) =>
      told.map(([, change, differs]) => [change, differs ?? null]);
    // Both in Markdown.
    expect(summary(compare(legacy(old), legacy(now)))).toEqual(expected);
    // And with one that has blocks, whichever is the older one.
    const blocks = {
      json: JSON.stringify(pageOf(store(pageJson(legacy(now)).content))),
    };
    expect(summary(compare(legacy(old), blocks))).toEqual(expected);
    expect(summary(compare(blocks, legacy(old)))).toEqual([
      ["removed", null],
      ["changed", "text"],
    ]);
    expect(compare(legacy(now), blocks).rows).toEqual([
      { change: "unchanged", count: 4, html: null },
    ]);
  });

  it("holds both states completely, whatever they are", () => {
    for (let seed = 0; seed < 30; seed++) {
      const random = createRandom(seed);
      const page = pageOf(store(canonical(randomPage(random)).content));
      const other = pageOf(store(canonical(randomPage(random)).content));
      // A few blocks of the one stand in the other, in another order.
      const mixed = structuredClone([
        ...(other.content ?? []).slice(0, 3),
        ...(page.content ?? []).toReversed().filter(() => random() < 0.7),
      ]);
      const next = pageOf(store(mixed as UnknownNode[]));
      const { rows } = compare(
        { json: JSON.stringify(page) },
        { json: JSON.stringify(next) },
        { unchanged: true },
      );
      const side = (name: "before" | "after") =>
        plain(
          rows
            .map((row) => (isChanged(row) ? (row[name] ?? "") : row.html))
            .join(""),
        );
      expect(side("before")).toBe(plain(pageToHtml(page)));
      expect(side("after")).toBe(plain(pageToHtml(next)));
    }
  });

  it("limits the work and the size of the answer", () => {
    const start = performance.now();
    const { omitted, rows, told } = compare(
      versionOf(rewritten(1)),
      versionOf(rewritten(10_000)),
    );
    // The process gives a task thirty seconds.
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(rows).toHaveLength(2_000);
    expect(told).toHaveLength(2_000);
    expect(omitted).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ before: expect.stringContaining("<del>") });
    expect(rows.at(-1)).toMatchObject({ before: null, after: null });
    const size = rows.reduce(
      (sum, row) =>
        sum +
        (isChanged(row)
          ? (row.before ?? "").length + (row.after ?? "").length
          : 0),
      0,
    );
    expect(size).toBeLessThanOrEqual(2_000_000);
  }, 60_000);
});

const pageJson = (source: Source): Page => {
  const opened = openPage(source);
  if (!opened.ok) throw new Error(opened.error.code);
  return JSON.parse(new TextDecoder().decode(opened.page));
};
/** A comparison cuts marked texts into pieces, so only what a reader sees is the same. */
const plain = (html: string) =>
  html.replace(/<\/?[a-z](?:"[^"]*"|[^">])*>/g, "");

describe("restoring a version", () => {
  const restore = (base: Source, version: Source | StoredPage) => {
    const result = prepareRestore({ base, version });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const { change, converted } = result;
    const start: Source = converted
      ? { format: 1, updates: [converted] }
      : base;
    const page = pageOf(after(start, change.update));
    expect(pageOf({ format: 1, updates: [change.state] })).toEqual(page);
    expect(JSON.parse(change.after)).toEqual(page);
    return { ...result, page };
  };
  const names = (page: Page) => page.content!.map(({ attrs }) => attrs!.id);

  it("gives back every block with its ID and touches only what is different", () => {
    const base = store(examplePage().content);
    const version = { json: JSON.stringify(pageOf(base)) };
    const markdown = pageToMarkdown(pageOf(base));
    const changed = after(
      base,
      write({
        base,
        markdown: `neu\n\n${markdown.replace("Achtung", "Achtsam")}`,
      }).change!.update,
    );
    const { page, change, changes } = restore(changed, version);
    expect(page).toEqual(JSON.parse(version.json));
    expect(changes.map((it) => it.change)).toEqual(["changed", "removed"]);
    expect(JSON.parse(change.before)).toEqual(pageOf(changed));
    const inserted = Y.decodeUpdate(change.update).structs;
    expect(inserted.reduce((sum, { length }) => sum + length, 0)).toBeLessThan(
      20,
    );
  });

  it("brings back what was moved, converted and deleted", () => {
    const was = [
      paragraph("a", "eins"),
      block("callout", "b", [paragraph("c", "zwei")], { kind: "tip" }),
      paragraph("d", "drei"),
    ];
    const now = [
      block("heading", "d", [text("drei")], { level: 1 }),
      paragraph("c", "zwei"),
      paragraph("e", "vier"),
    ];
    const { page, changes } = restore(store(now), versionOf(was));
    expect(page.content).toEqual(was);
    expect(changes.map(({ change, id: it }) => [change, it])).toEqual([
      ["added", id("a")],
      ["added", id("b")],
      ["moved", id("c")],
      ["converted", id("d")],
      ["removed", id("e")],
    ]);
  });

  it("keeps the block that stood for a base under its former name", () => {
    const former = block("database", "data", undefined, { database: "d-1" });
    const base = store([paragraph("a", "Eins"), former]);
    const { change } = write({
      base,
      markdown: `Zwei\n\n::unsupported[database]{#${id("data")}}`,
    });
    const next = after(base, change!.update);
    expect(pageOf(next).content).toMatchObject([
      { content: [text("Zwei")] },
      former,
    ]);
    const without = store([paragraph("a", "Eins")]);
    const version = versionOf([paragraph("a", "Eins"), former]);
    expect(restore(next, version).page).toEqual(pageOf(base));
    expect(restore(without, version).page).toEqual(pageOf(base));
  });

  it("has an empty change if nothing is different", () => {
    const base = store(examplePage().content);
    const version = { json: JSON.stringify(pageOf(base)) };
    const { change, changes, plan } = restore(base, version);
    expect(changes).toEqual([]);
    expect(change.update).toEqual(Uint8Array.of(0, 0));
    // Others may have written in the meantime. Then it does nothing either.
    const { current, theirs } = typed(base, "Achtung", "Vorsicht");
    const joined = merged(
      mergeWrite({ current, plan, changedBlocks: theirs }),
    ).change;
    expect(joined.update).toEqual(Uint8Array.of(0, 0));
    expect(JSON.parse(joined.before)).toEqual(pageOf(current));
  });

  const typed = (base: Source, from: string, to: string) => {
    const markdown = pageToMarkdown(pageOf(base)).replace(from, to);
    const { change } = write({ base, markdown });
    return { current: after(base, change!.update), theirs: change!.blocks };
  };

  it("joins with what others write meanwhile, or refuses", () => {
    const base = store([
      paragraph("a", "eins"),
      paragraph("b", "zwei"),
      paragraph("c", "drei"),
    ]);
    const { plan } = restore(
      base,
      versionOf([paragraph("a", "alt"), paragraph("b", "zwei")]),
    );
    const other = typed(base, "zwei", "zwei neu");
    const { change } = merged(
      mergeWrite({ current: other.current, plan, changedBlocks: other.theirs }),
    );
    expect(textOf(pageOf(after(other.current, change.update)))).toBe(
      "altzwei neu",
    );
    // This block would be removed.
    const same = typed(base, "drei", "drei neu");
    expect(
      mergeWrite({ current: same.current, plan, changedBlocks: same.theirs }),
    ).toMatchObject({ error: { code: "block_conflict", blocks: [id("c")] } });
  });

  it("finds the blocks of a version in Markdown by their content", () => {
    const base = store([
      paragraph("a", "ganz neu"),
      block("heading", "b", [text("Alt")], { level: 1 }),
      paragraph("c", "der zweite Text", { color: "red" }),
    ]);
    const { page } = restore(
      base,
      legacy("# Alt\n\nder erste Text\n\nam Ende\n"),
    );
    expect(pageToMarkdown(page)).toBe("# Alt\n\nder erste Text\n\nam Ende\n");
    expect(names(page).slice(0, 2)).toEqual([id("b"), id("c")]);
    // The page itself may still be in Markdown.
    const { converted, page: same } = restore(
      legacy("neu"),
      legacy("alt\n\nneu"),
    );
    expect(converted).not.toBeNull();
    expect(textOf(same)).toBe("altneu");
  });

  it("goes back and forth between any two pages", () => {
    for (let seed = 100; seed < 130; seed++) {
      const random = createRandom(seed);
      const page = pageOf(store(canonical(randomPage(random)).content));
      const base = store(canonical(randomPage(random)).content);
      expect(restore(base, { json: JSON.stringify(page) }).page).toEqual(page);
      const markdown = pageToMarkdown(page);
      const back = restore(base, legacy(markdown)).page;
      const ids = nodesIn(back).flatMap(
        ({ attrs }) => (attrs?.id as string) ?? [],
      );
      expect(new Set(ids).size).toBe(ids.length);
      const withoutIds = (it: Page) =>
        pageToMarkdown(it).replace(/#[a-z][a-z0-9]{11}/g, "");
      expect(withoutIds(back)).toBe(withoutIds(pageJson(legacy(markdown))));
    }
  });

  it("does not take long when every text is another one", () => {
    const base = store(rewritten(1));
    const version = versionOf(rewritten(10_000));
    const start = performance.now();
    const { page } = restore(base, version);
    // The process gives a task thirty seconds.
    expect(performance.now() - start).toBeLessThan(20_000);
    expect(page).toEqual(JSON.parse(version.json));
  }, 60_000);

  it("refuses a version of a newer format, one that is no page and one too large", () => {
    const base = store([paragraph("a", "Text")]);
    const page = (value: object) => ({
      json: JSON.stringify({
        formatVersion: FORMAT_VERSION,
        type: "doc",
        ...value,
      }),
    });
    const refused = (version: StoredPage) => {
      const result = prepareRestore({ base, version });
      return result.ok ? null : result.error;
    };
    expect(refused(page({ formatVersion: FORMAT_VERSION + 1 }))).toEqual({
      code: "newer_format",
    });
    expect(refused(page({ content: [{ type: "heading" }] }))).toMatchObject({
      code: "invalid_result",
    });
    const content = Array.from({ length: 5_001 }, (_, index) =>
      paragraph(`p${index}x`, "a"),
    );
    expect(refused(page({ content }))).toEqual({
      code: "page_too_large",
      of: "blocks",
      limit: 5_000,
    });
    expect(findBlock(pageOf(base), id("a"))).toBeDefined();
  });
});
