import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { canonical } from "../format/canonical";
import { examplePage } from "../format/example-page";
import { FORMAT_VERSION, type Page, type UnknownNode } from "../format/types";
import { checkPage } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import { trimEnds } from "../format/trim-ends";
import { mergeWrite, type MergeInput } from "./merge";
import { prepareWrite } from "./prepare";
import { blockIdFrom } from "./repair";
import type { Source } from "./source";
import { createTypes, FRAGMENT, itemKey, loadDoc } from "./state";
import {
  after,
  contentOf,
  findBlock,
  merged,
  pageOf,
  store,
  textOf,
  write,
  type Prepared,
} from "./test-page";

const id = (name: string) => name.padEnd(12, "0");
const text = (value: string, ...marks: string[]): UnknownNode => ({
  type: "text",
  text: value,
  ...(marks.length > 0 && { marks: marks.map((type) => ({ type })) }),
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
const paragraph = (name: string, ...content: (string | UnknownNode)[]) =>
  block(
    "paragraph",
    name,
    content.map((it) => (typeof it === "string" ? text(it) : it)),
  );
const list = (name: string, ...items: string[]) =>
  block(
    "bulletList",
    name,
    items.map((it) => block("listItem", `i${it}`, [paragraph(`p${it}`, it)])),
  );

const markdownOf = (source: Source) => pageToMarkdown(pageOf(source));
/** One agent reads, another one writes, then the first one. */
function race(
  base: Source,
  first: (markdown: string) => string,
  second: (markdown: string) => string,
) {
  const a = write({ base, markdown: first(markdownOf(base)) });
  const b = write({ base, markdown: second(markdownOf(base)) });
  const current = after(base, a.change!.update);
  const result = mergeWrite({
    current,
    plan: b.plan!,
    changedBlocks: a.change!.blocks,
  });
  const page = () => {
    const { change } = merged(result);
    const joined = pageOf(after(current, change.update));
    expect(JSON.parse(change.before)).toEqual(pageOf(current));
    expect(JSON.parse(change.after)).toEqual(joined);
    return joined;
  };
  return { a, b, current, result, page };
}
const swap = (from: string, to: string) => (markdown: string) => {
  expect(markdown).toContain(from);
  return markdown.replace(from, to);
};
const conflict = (...names: string[]) => ({
  ok: false,
  error: { code: "block_conflict", blocks: names.map(id) },
});

/** Client and number of characters of everything a change inserts, and how many it deletes. */
function sizeOf(update: Uint8Array) {
  const { structs, ds } = Y.decodeUpdate(update);
  const sum = (lengths: number[]) => lengths.reduce((a, b) => a + b, 0);
  return {
    added: sum(structs.map((it) => it.length)),
    removed: sum([...ds.clients.values()].flat().map(({ len }) => len)),
  };
}

describe("a change of one author", () => {
  const change = (base: Source, edit: (markdown: string) => string) => {
    const result = write({ base, markdown: edit(markdownOf(base)) });
    const page = pageOf(after(base, result.change!.update));
    expect(pageOf({ format: 1, updates: [result.change!.state] })).toEqual(
      page,
    );
    expect(result.converted).toBeNull();
    expect(JSON.parse(result.change!.before)).toEqual(pageOf(base));
    expect(JSON.parse(result.change!.after)).toEqual(page);
    return { ...result, page, size: sizeOf(result.change!.update) };
  };

  it("touches nothing but the characters that are different", () => {
    const base = store(examplePage().content);
    const was = pageOf(base);
    const { page, size, changes } = change(base, swap("Achtung", "Achtsam"));
    expect(size).toEqual({ added: 3, removed: 3 });
    expect(changes).toHaveLength(1);
    const { id } = changes[0]!;
    const known = JSON.stringify(was).replace("Achtung", "Achtsam");
    expect(JSON.stringify(page)).toBe(known);
    expect(textOf(findBlock(page, id!))).toBe("Achtsam");
  });

  it("inserts single words into a text", () => {
    const base = store([
      paragraph("a", "Eins ", text("zwei", "bold"), " drei 🚀 vier"),
    ]);
    const {
      page,
      size,
      change: stored,
    } = change(base, swap("🚀 vier", "🚀 oder vier"));
    expect(size).toEqual({ added: 5, removed: 0 });
    expect(stored!.blocks).toEqual([id("a")]);
    expect(page.content).toEqual([
      paragraph("a", "Eins ", text("zwei", "bold"), " drei 🚀 oder vier"),
    ]);
  });

  it("does not split a character of two units", () => {
    const { page } = change(
      store([paragraph("a", "Eins zwei drei x🚀y")]),
      swap("🚀", "🚁"),
    );
    expect(page.content).toEqual([paragraph("a", "Eins zwei drei x🚁y")]);
  });

  it("changes marks without the text", () => {
    const base = store([
      paragraph("a", "Eins ", text("zwei", "bold"), " drei"),
    ]);
    const { page, size } = change(base, () => "Eins zwei *drei*");
    expect(page.content).toEqual([
      paragraph("a", "Eins zwei ", text("drei", "italic")),
    ]);
    expect(size.added).toBeLessThan(5);
  });

  it("puts an object into a text and takes it out again", () => {
    const base = store([paragraph("a", "Eins zwei drei")]);
    const mention = { type: "mention", attrs: { account: "k-1" } };
    const added = change(
      base,
      swap("zwei", 'vor :mention[]{account="k-1"} nach'),
    );
    expect(added.page.content).toEqual([
      paragraph("a", "Eins vor ", mention, " nach drei"),
    ]);
    expect(added.newTargets).toEqual([{ kind: "account", id: "k-1" }]);

    const next = after(base, added.change!.update);
    const gone = change(next, (it) => it.replace(/:mention.*}/, "wieder"));
    expect(textOf(gone.page)).toBe("Eins vor wieder nach drei");
    expect(contentOf(gone.page.content![0])).toHaveLength(1);
    expect(gone.losses).toEqual([{ id: id("a"), kind: "mention" }]);
    expect(gone.newTargets).toEqual([]);
  });

  it("keeps the cells of a table that a column is added to", () => {
    const cell = (type: string, value: string) => ({
      type,
      content: [text(value)],
    });
    const base = store([
      block("table", "t", [
        block("tableRow", "r1", [
          cell("tableHeader", "Name der Sache"),
          cell("tableHeader", "Betrag"),
        ]),
        block("tableRow", "r2", [
          cell("tableCell", "eins"),
          cell("tableCell", "zwei"),
        ]),
      ]),
    ]);
    const { page, size } = change(
      base,
      () =>
        "| Name der Sache | neu | Betrag |\n| - | - | - |\n| eins | x | zwei |",
    );
    expect(textOf(page)).toBe("Name der SacheneuBetrageinsxzwei");
    expect(size.removed).toBe(0);
  });

  it("names every kind of change", () => {
    const base = store([
      paragraph("a", "Bleibt ganz genau so"),
      paragraph("b", "Dieser Absatz wird eine Überschrift"),
      paragraph("c", "Dieser Text wandert nach oben"),
      paragraph("d", "Wird ersatzlos gelöscht"),
      paragraph("e", "Hier ändert sich ein Wort"),
    ]);
    const {
      page,
      change: stored,
      changes,
    } = change(base, () =>
      [
        "Dieser Text wandert nach oben",
        "Bleibt ganz genau so",
        "# Dieser Absatz wird eine Überschrift",
        "Hier ändert sich das Wort",
        "Ganz frisch",
      ].join("\n\n"),
    );
    const added = page.content!.at(-1)!.attrs!.id as string;
    expect(changes.map(({ change, id }) => [change, id])).toEqual([
      ["moved", id("c")],
      ["converted", id("b")],
      ["changed", id("e")],
      ["added", added],
      ["removed", id("d")],
    ]);
    expect(stored!.blocks.toSorted()).toEqual(
      [id("b"), id("c"), id("d"), id("e"), added].toSorted(),
    );
    expect(page.content!.map(({ attrs }) => attrs!.id)).toEqual([
      id("c"),
      id("a"),
      id("b"),
      id("e"),
      added,
    ]);
  });

  it("writes nothing if nothing is different", () => {
    const base = store(examplePage().content);
    const result = write({ base, markdown: markdownOf(base) });
    expect(result).toMatchObject({ change: null, plan: null, changes: [] });
  });

  it("writes nothing and says what would be lost", () => {
    const image = block("image", "b", undefined, { file: "f-1" });
    const base = store([paragraph("a", "Text"), image]);
    const input = { base, markdown: "Text" };
    expect(prepareWrite(input)).toMatchObject({
      ok: false,
      error: {
        code: "content_would_be_lost",
        losses: [{ id: id("b"), kind: "image" }],
      },
    });
    const allowLoss = [{ id: id("b"), kind: "image" as const }];
    expect(prepareWrite({ ...input, allowLoss })).toMatchObject({ ok: true });
  });

  it("refuses a page with too many blocks", () => {
    const markdown = "a\n\n".repeat(5_001);
    expect(prepareWrite({ base: store([]), markdown })).toEqual({
      ok: false,
      error: { code: "page_too_large", of: "blocks", limit: 5_000 },
    });
  });

  it("lets a state that is too large only become smaller", () => {
    const base = store([
      block("poll", "x", undefined, { data: "a".repeat(4_000_000) }),
      paragraph("a", "Eins zwei"),
    ]);
    const grow = { base, markdown: `${markdownOf(base)}\n\nneu` };
    expect(prepareWrite(grow)).toEqual({
      ok: false,
      error: { code: "page_too_large", of: "state", limit: 4_000_000 },
    });
    expect(write({ base, markdown: "Eins zwei" }).change).not.toBeNull();
  });

  it("refuses a page with a newer format or damaged bytes", () => {
    const base = {
      ...store([paragraph("a", "Text")]),
      format: FORMAT_VERSION + 1,
    } as Source;
    expect(prepareWrite({ base, markdown: "neu" })).toEqual({
      ok: false,
      error: { code: "newer_format" },
    });
    const damaged = { format: 1, updates: [new Uint8Array([9, 9, 9])] };
    expect(prepareWrite({ base: damaged, markdown: "neu" })).toEqual({
      ok: false,
      error: { code: "invalid_state" },
    });
  });
});

describe("changes of two authors from the same state", () => {
  const base = store([
    paragraph("a", "Der erste Absatz hat einen Satz."),
    paragraph("b", "Der zweite Absatz auch."),
    block("callout", "c", [paragraph("d", "Innen steht ein Hinweis.")], {
      kind: "tip",
    }),
    list("l", "eins", "zwei"),
  ]);

  it("keeps both in different blocks", () => {
    const { page, result } = race(
      base,
      swap("erste Absatz", "erste kurze Absatz"),
      swap("zweite Absatz", "zweite lange Absatz"),
    );
    expect(textOf(page())).toMatch(/erste kurze .*zweite lange /);
    expect(result).toMatchObject({ merged: [] });
  });

  it("keeps both in the same block and names it", () => {
    const { page, result } = race(
      base,
      swap("Der erste", "Der allererste"),
      swap("einen Satz", "einen einzigen Satz"),
    );
    expect(textOf(findBlock(page(), id("a")))).toBe(
      "Der allererste Absatz hat einen einzigen Satz.",
    );
    expect(result).toMatchObject({ merged: [id("a")] });
  });

  it("keeps both words at the same place and both texts in an empty block", () => {
    const words = race(
      base,
      swap("hat einen", "hat ALPHA einen"),
      swap("hat einen", "hat BETA einen"),
    );
    const text = textOf(findBlock(words.page(), id("a")));
    expect(text).toContain("ALPHA");
    expect(text).toContain("BETA");

    const empty = store([paragraph("a")]);
    const filled = race(
      empty,
      () => "::blank\n\nALPHA",
      () => "BETA",
    );
    expect(textOf(filled.page())).toContain("BETA");
    expect(textOf(filled.page())).toContain("ALPHA");
  });

  it("keeps a word in a text that the other one replaced", () => {
    const { page } = race(
      base,
      swap("Der erste Absatz hat einen Satz.", "Der erste Absatz ist neu."),
      swap("einen Satz", "einen langen Satz"),
    );
    expect(textOf(findBlock(page(), id("a")))).toContain("langen");
  });

  it("keeps a word behind an object that the other one inserted", () => {
    const { page } = race(
      base,
      swap("hat einen", 'hat :mention[]{account="k-1"} einen'),
      swap("einen Satz", "einen langen Satz"),
    );
    const found = findBlock(page(), id("a"));
    expect(textOf(found)).toContain("langen");
    expect(contentOf(found).map(({ type }) => type)).toContain("mention");
  });

  it("lets the later write decide about one attribute", () => {
    const color = (name: string) => (markdown: string) =>
      markdown.replace(/^Der erste.*$/m, `:::style{color="${name}"}\n$&\n:::`);
    // Without the rule the random client IDs would decide.
    for (let round = 0; round < 10; round++) {
      const { page } = race(base, color("red"), color("blue"));
      expect(findBlock(page(), id("a"))!.attrs!.color).toBe("blue");
    }
  });

  it("joins blocks that both add at the same place", () => {
    const { page } = race(
      base,
      swap("Der zweite", "Neu von A.\n\nDer zweite"),
      swap("Der zweite", "Neu von B.\n\nDer zweite"),
    );
    expect(textOf(page())).toContain("Neu von A.");
    expect(textOf(page())).toContain("Neu von B.");
  });

  const first = "Der erste Absatz hat einen Satz.\n\n";
  const edit = swap("erste Absatz", "erste kurze Absatz");
  const remove = swap(first, "");
  const move = (markdown: string) => `${remove(markdown)}\n\n${first}`;
  const convert = swap("Der erste", "# Der erste");
  const editInside = swap("Innen steht", "Innen steht doch");
  const removeOutside = (markdown: string) =>
    markdown.replace(/^:::callout[\s\S]*?^:::\n\n/m, "");
  const unwrap = (markdown: string) => markdown.replace(/^:::.*\n/gm, "");

  it.each<[string, (m: string) => string, (m: string) => string, string[]]>([
    ["delete what was changed", edit, remove, ["a"]],
    ["move what was changed", edit, move, ["a"]],
    ["convert what was changed", edit, convert, ["a"]],
    ["change what was deleted", remove, edit, ["a"]],
    ["change what was moved", move, edit, ["a"]],
    ["change what was converted", convert, edit, ["a"]],
    ["delete what was deleted", remove, remove, ["a"]],
    ["move what was moved", move, move, ["a"]],
    ["delete around what was changed", editInside, removeOutside, ["c", "d"]],
    ["change in what was deleted", removeOutside, editInside, ["c", "d"]],
    ["take apart around what was changed", editInside, unwrap, ["c", "d"]],
    [
      "add to a list that was deleted",
      (markdown) => markdown.replace(/^- [\s\S]*/m, ""),
      (markdown) => `${markdown.trimEnd()}\n- drei`,
      ["l"],
    ],
    [
      "delete a list that something was added to",
      (markdown) => `${markdown.trimEnd()}\n- drei`,
      (markdown) => markdown.replace(/^- [\s\S]*/m, ""),
      ["l"],
    ],
  ])("refuses to %s", (_, theirs, ours, blocks) => {
    const { result } = race(base, theirs, ours);
    expect(result).toEqual(conflict(...blocks));
  });

  it("refuses what is only invalid together", () => {
    const { result } = race(
      base,
      (markdown) => markdown.replace(/^- eins\n+/m, ""),
      (markdown) => markdown.replace(/^- zwei\n*/m, ""),
    );
    expect(result).toEqual(conflict("l"));
  });

  it("refuses to delete a column in which a cell was changed", () => {
    const cells = (type: string, ...values: string[]) =>
      values.map((it) => ({ type, content: [text(it)] }));
    const table = store([
      block("table", "t", [
        block("tableRow", "r1", cells("tableHeader", "A", "B")),
        block("tableRow", "r2", cells("tableCell", "eins", "zwei")),
      ]),
    ]);
    const { result } = race(
      table,
      swap("zwei", "zwei neu"),
      () => "| A |\n| - |\n| eins |",
    );
    expect(result).toEqual(conflict("r2"));
  });

  it("refuses to write into a text that an editor has replaced", () => {
    const { plan } = write({ base, markdown: edit(markdownOf(base)) });
    const doc = loadDoc((base as { updates: Uint8Array[] }).updates);
    const vector = Y.encodeStateVector(doc);
    const element = doc.getXmlFragment(FRAGMENT).get(0) as Y.XmlElement;
    element.delete(0, 1);
    element.insert(0, createTypes([text("Der erste Absatz hat einen Satz.")]));
    const current = after(base, Y.encodeStateAsUpdate(doc, vector));
    expect(
      mergeWrite({ current, plan: plan!, changedBlocks: [id("a")] }),
    ).toEqual(conflict("a"));
  });

  it("keeps to the limits for both together", () => {
    const paragraphs = "a\n\n".repeat(2_600);
    const { result } = race(
      store([]),
      () => paragraphs,
      () => paragraphs,
    );
    expect(result).toEqual({
      ok: false,
      error: { code: "page_too_large", of: "blocks", limit: 5_000 },
    });
  });

  it("refuses bytes that do not belong to the page", () => {
    const { plan } = race(base, edit, editInside).b as Required<Prepared>;
    const input = (source: Partial<MergeInput>): MergeInput => ({
      current: base,
      plan: { ...plan!, touched: [] },
      changedBlocks: [],
      ...source,
    });
    const failure = { ok: false, error: { code: "invalid_state" } };
    expect(mergeWrite(input({ current: store([]) }))).toEqual(failure);
    const current = { format: 1, updates: [new Uint8Array([7])] };
    expect(mergeWrite(input({ current }))).toEqual(failure);
    expect(
      mergeWrite(
        input({ current: { ...base, format: FORMAT_VERSION + 1 } as Source }),
      ),
    ).toMatchObject({ error: { code: "newer_format" } });
  });
});

describe("a block ID that stands there twice", () => {
  /** What is left when two editors move the same block. */
  const double = () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment(FRAGMENT);
    fragment.insert(
      0,
      createTypes([
        paragraph("a", "Eins"),
        paragraph("a", "Zwei"),
        paragraph("b", "Drei"),
      ]),
    );
    const second = blockIdFrom(itemKey(fragment.get(1) as Y.XmlElement));
    return {
      base: { format: 1, updates: [Y.encodeStateAsUpdate(doc)] },
      second,
    };
  };

  it("is repaired with the change, the first place keeps it", () => {
    const { base, second } = double();
    const markdown = "Eins\n\nZwei\n\nDrei mal";
    const { change } = write({ base, markdown });
    expect(change!.blocks).toEqual([second, id("b")]);
    const page = pageOf(after(base, change!.update));
    expect(checkPage(page).ok).toBe(true);
    expect(page.content!.map(({ attrs }) => attrs!.id)).toEqual([
      id("a"),
      second,
      id("b"),
    ]);
  });

  it("is repaired when it is only there after another change", () => {
    const base = store([paragraph("a", "Eins"), paragraph("b", "Zwei")]);
    const { plan } = write({ base, markdown: "Eins\n\nZwei mal" });
    const doc = loadDoc((base as { updates: Uint8Array[] }).updates);
    const vector = Y.encodeStateVector(doc);
    doc
      .getXmlFragment(FRAGMENT)
      .insert(2, createTypes([paragraph("a", "Eins")]));
    const current = after(base, Y.encodeStateAsUpdate(doc, vector));
    const { change } = merged(
      mergeWrite({ current, plan: plan!, changedBlocks: [id("a")] }),
    );
    const page: Page = pageOf(after(current, change.update));
    const ids = page.content!.map(({ attrs }) => attrs!.id as string);
    expect(ids.slice(0, 2)).toEqual([id("a"), id("b")]);
    expect(change.blocks).toEqual([ids[2], id("b")]);
    expect(new Set(ids).size).toBe(3);
  });
});

it("keeps unknown blocks and marks next to a change as they are", () => {
  const base = store(canonical(examplePage()).content);
  const was = pageOf(base);
  const markdown = `${markdownOf(base)}\n\nneu`;
  const page = pageOf(after(base, write({ base, markdown }).change!.update));
  expect(page.content!.slice(0, -1)).toEqual(was.content);
});

describe("Markdown without the whitespace at the ends", () => {
  it("changes nothing when it comes back", () => {
    const base = store([
      paragraph("a", "Eins "),
      paragraph("b", text("Zwei "), { type: "hardBreak" }),
      block("bulletList", "l", [
        block("listItem", "i", [paragraph("p", "Drei ")]),
      ]),
    ]);
    const markdown = trimEnds(markdownOf(base));
    expect(markdown).not.toMatch(/&#x|:br/);
    const result = write({ base, markdown });
    expect(result.change).toBeNull();
  });
});
