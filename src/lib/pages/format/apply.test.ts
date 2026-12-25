import { describe, expect, it } from "vitest";
import { applyMarkdown, type ChangeInput } from "./apply";
import { examplePage } from "./example-page";
import type { Loss } from "./losses";
import type { Page, UnknownNode } from "./types";
import { checkPage } from "./validate";
import { pageToMarkdown } from "./write";

const id = (number: number) => `block${String(number).padStart(7, "0")}`;
const loss = (number: number, kind: Loss["kind"]): Loss => ({
  id: id(number),
  kind,
});
const text = (value: string) => ({ type: "text", text: value });
const paragraph = (number: number, value: string, attrs = {}): UnknownNode => ({
  type: "paragraph",
  attrs: { id: id(number), ...attrs },
  content: [text(value)],
});
const pageOf = (...content: UnknownNode[]) =>
  ({ formatVersion: 1, type: "doc", content }) as Page;

function succeed(input: ChangeInput) {
  const before = structuredClone(input.base);
  const result = applyMarkdown(input);
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  expect(input.base).toEqual(before);
  expect(checkPage(result.page).ok).toBe(true);
  return result;
}

function failWith(input: ChangeInput) {
  const result = applyMarkdown(input);
  if (result.ok) throw new Error("It was accepted.");
  return result.error;
}

/** Every block with an ID, as a line of its own: what is inside is left to its own entry. */
function blocksOf(page: Page) {
  const blocks = new Map<string, unknown>();
  const visit = (nodes: UnknownNode[], owner: unknown[]) => {
    for (const node of nodes) {
      const blockId = node.attrs?.id as string | undefined;
      const own: unknown[] = [node.type, node.attrs, node.text, node.marks];
      if (blockId) blocks.set(blockId, own);
      else owner.push(own);
      visit((node.content ?? []) as UnknownNode[], blockId ? own : owner);
    }
  };
  visit((page.content ?? []) as UnknownNode[], []);
  return blocks;
}

/** Replaces text in the Markdown of the page, which has to be there. */
function edit(page: Page, ...replacements: [string, string][]): string {
  return replacements.reduce((markdown, [from, to]) => {
    expect(markdown.split(from)).toHaveLength(2);
    return markdown.replace(from, () => to);
  }, pageToMarkdown(page));
}

/** Applies it and expects that no block but the named ones is different. */
function expectOnly(
  numbers: number[],
  markdown: string,
  { base = examplePage(), ...options }: Partial<ChangeInput> = {},
) {
  const result = succeed({ base, markdown, ...options });
  const [before, after] = [blocksOf(base), blocksOf(result.page)];
  const names = numbers.map(id);
  for (const [blockId, block] of before) {
    if (!names.includes(blockId)) expect(after.get(blockId)).toEqual(block);
  }
  return {
    ...result,
    after,
    added: [...after.keys()].filter((blockId) => !before.has(blockId)),
  };
}

describe("the example page with every block", () => {
  it("stays the same object by object if nothing changed", () => {
    const base = examplePage();
    const { page, changes } = succeed({ base, markdown: pageToMarkdown(base) });
    expect(changes).toEqual([]);
    page.content!.forEach((block, index) =>
      expect(block).toBe(base.content![index]),
    );
  });

  it("stays the same with other titles and another way to write Markdown", () => {
    const base = examplePage();
    const markdown = pageToMarkdown(base, (kind) => `Neuer Titel ${kind}`)
      .replace("- außen\n  - innen", "* außen\n    + innen")
      .replace("*kursiv*", "<!-- -->_kursiv_")
      .replace("<!-- -->", "")
      .replace("- [x] erledigt\n- [ ] offen", "* [X] erledigt\n\n* [ ] offen")
      .replace("---\n\n:::callout", "***\n\n::::callout")
      .replace("Achtung\n:::", "Achtung\n::::");
    const { page, changes } = succeed({ base, markdown });
    expect(changes).toEqual([]);
    expect(page).toEqual(base);
  });

  it("changes one paragraph", () => {
    const markdown = edit(examplePage(), ["Achtung", "Achtung, Stufe!"]);
    const { changes, added } = expectOnly([27], markdown);
    expect(added).toEqual([]);
    expect(changes).toEqual([
      { change: "changed", id: id(27), type: "paragraph" },
    ]);
  });

  it("moves a paragraph", () => {
    const base = pageOf(
      ...(examplePage().content as UnknownNode[]),
      paragraph(90, "Ein Absatz auf Reisen."),
    );
    const markdown = edit(
      base,
      ["\n\nEin Absatz auf Reisen.", ""],
      ["> Zitat", "Ein Absatz auf Reisen.\n\n> Zitat"],
    );
    const { changes, page } = expectOnly([], markdown, { base });
    expect(changes).toEqual([
      { change: "moved", id: id(90), type: "paragraph" },
    ]);
    expect(page.content![7]).toBe(base.content!.at(-1));
  });

  it("moves a paragraph into another block", () => {
    const base = pageOf(
      ...(examplePage().content as UnknownNode[]),
      paragraph(90, "Ein Absatz auf Reisen."),
    );
    const markdown = edit(
      base,
      ["\n\nEin Absatz auf Reisen.", ""],
      ["Achtung", "Achtung\n\nEin Absatz auf Reisen."],
    );
    const { changes } = expectOnly([], markdown, { base });
    expect(changes).toEqual([
      { change: "moved", id: id(90), type: "paragraph" },
    ]);
  });

  it("renames a heading", () => {
    const markdown = edit(examplePage(), ["Überschrift 🚀", "Ziele"]);
    const { changes, after } = expectOnly([1], markdown);
    expect(changes).toEqual([
      { change: "changed", id: id(1), type: "heading" },
    ]);
    expect(after.get(id(1))).toEqual([
      "heading",
      { id: id(1), level: 1, color: "blue", align: "center" },
      undefined,
      undefined,
      ["text", undefined, "Ziele", undefined],
    ]);
  });

  it("adds an item to a list and changes another one", () => {
    const markdown = edit(
      examplePage(),
      ["- [ ] offen", "- [ ] offen\n- [ ] neu"],
      ["  - innen", "  - innen\n  - dazu"],
    );
    const { changes, added } = expectOnly([], markdown);
    expect(added).toHaveLength(4);
    expect(changes.map(({ change, type }) => [change, type])).toEqual([
      ["added", "listItem"],
      ["added", "paragraph"],
      ["added", "taskItem"],
      ["added", "paragraph"],
    ]);
  });

  it("checks a task", () => {
    const markdown = edit(examplePage(), ["- [ ] offen", "- [x] offen"]);
    const { changes } = expectOnly([17], markdown);
    expect(changes).toEqual([
      { change: "changed", id: id(17), type: "taskItem" },
    ]);
  });

  it("copies blocks with a directive", () => {
    const base = examplePage();
    const callout = `:::callout{#${id(26)} kind="warning" icon="⚠️"}\nAchtung\n:::`;
    const poll = `::unsupported[poll: Morgen]{#${id(42)}}`;
    const image = `::image[Bild]{#${id(37)} file="file-2"}`;
    const markdown = `${pageToMarkdown(base)}\n${callout}\n\n${poll}\n\n${image}`;
    const { page, changes, added } = expectOnly([], markdown);
    expect(page.content!.slice(0, base.content!.length)).toEqual(base.content);
    const [first, second, third] = page.content!.slice(
      base.content!.length,
    ) as UnknownNode[];
    // Callout with its paragraph, poll with its paragraph, image.
    expect(added).toHaveLength(5);
    expect(first).toMatchObject({
      attrs: { kind: "warning", icon: "⚠️" },
      content: [{ content: [text("Achtung")] }],
    });
    expect(second).toMatchObject({
      type: "poll",
      attrs: { question: "Wann?" },
      content: [{ content: [text("Morgen")] }],
    });
    expect(third!.attrs).toMatchObject({ file: "file-2" });
    expect(changes.every(({ change }) => change === "added")).toBe(true);
  });

  it("refuses to delete an image unless it is allowed", () => {
    const base = examplePage();
    const markdown = pageToMarkdown(base).replace(/::image.*\n\n/, "");
    const other = loss(38, "file");
    expect(failWith({ base, markdown, allowLoss: [other] })).toEqual({
      code: "content_would_be_lost",
      losses: [loss(37, "image")],
      unusedAllowances: [other],
    });
    const { changes, losses } = expectOnly([37], markdown, {
      allowLoss: [loss(37, "image")],
    });
    expect(losses).toEqual([loss(37, "image")]);
    expect(changes).toEqual([{ change: "removed", id: id(37), type: "image" }]);
  });

  it("reports a colored block without its directive", () => {
    const base = examplePage();
    const markdown = edit(base, [
      ':::style{color="blue" align="center"}\n# Überschrift 🚀\n:::',
      "# Überschrift 🚀",
    ]);
    expect(failWith({ base, markdown })).toMatchObject({
      losses: [loss(1, "style")],
    });
    const allowLoss = [loss(1, "style")];
    const { after } = expectOnly([1], markdown, { allowLoss });
    expect(after.has(id(1))).toBe(true);
  });

  it("refuses a placeholder that the page does not have", () => {
    const base = examplePage();
    const poll = `::unsupported[poll: Morgen]{#${id(42)}}`;
    for (const [written, name] of [
      ["::unsupported[x]{#unknown00001}", "unknown00001"],
      // A block that Markdown shows as it is, one inside of an unknown block, and none.
      [`::unsupported[x]{#${id(26)}}`, id(26)],
      [`::unsupported[x]{#${id(43)}}`, id(43)],
      ["::unsupported[x]", null],
    ] as const) {
      expect(
        failWith({
          base,
          markdown: edit(base, [poll, `${poll}\n\n${written}`]),
        }),
      ).toEqual({
        code: "unknown_placeholder",
        placeholders: [{ id: name }],
      });
    }
  });

  it("names everything that goes missing when the page is written anew", () => {
    const base = examplePage();
    const markdown = "## Ganz neu\n\nMit einem anderen Text.";
    const error = failWith({ base, markdown });
    const losses = [
      loss(1, "style"),
      loss(2, "style"),
      loss(2, "reference"),
      loss(2, "weblink"),
      loss(2, "mention"),
      loss(2, "underline"),
      loss(2, "color"),
      loss(3, "unsupported"),
      loss(22, "table"),
      loss(26, "callout"),
      loss(28, "details"),
      loss(30, "columns"),
      loss(37, "image"),
      loss(38, "file"),
      loss(39, "base"),
      loss(40, "bookmark"),
      loss(41, "bookmark"),
      loss(42, "unsupported"),
      loss(44, "board"),
      loss(45, "app"),
      loss(46, "form"),
      loss(47, "button"),
    ];
    expect(error).toMatchObject({ code: "content_would_be_lost", losses });
    const { page } = succeed({ base, markdown, allowLoss: losses });
    expect(page.content).toHaveLength(2);
  });

  it("keeps every other block when one of them is removed", () => {
    const base = examplePage();
    base.content!.forEach((_, index) => {
      const rest = base.content!.toSpliced(index, 1);
      const markdown = pageToMarkdown({ ...base, content: rest });
      const result = applyMarkdown({ base, markdown });
      const allowLoss =
        !result.ok && result.error.code === "content_would_be_lost"
          ? result.error.losses
          : [];
      const { page } = succeed({ base, markdown, allowLoss });
      expect(page.content).toEqual(rest);
    });
  });
});

describe("matching", () => {
  it("keeps equal paragraphs in their order", () => {
    const base = pageOf(
      paragraph(1, "gleich"),
      paragraph(2, "A"),
      paragraph(3, "gleich"),
      paragraph(4, "B"),
      paragraph(5, "gleich"),
    );
    const { changes } = succeed({
      base,
      markdown: "A\n\ngleich\n\nB\n\ngleich\n\ngleich",
    });
    expect(changes).toEqual([
      { change: "moved", id: id(1), type: "paragraph" },
    ]);
    const shorter = succeed({ base, markdown: "gleich\n\nA\n\nB\n\ngleich" });
    expect(shorter.changes).toEqual([
      { change: "removed", id: id(3), type: "paragraph" },
    ]);
  });

  it("does not mix up equal texts in different containers", () => {
    const callout = (number: number, kind: string): UnknownNode => ({
      type: "callout",
      attrs: { id: id(number), kind },
      content: [paragraph(number + 1, "x")],
    });
    const base = pageOf(callout(1, "note"), callout(3, "tip"));
    const { page } = succeed({
      base,
      markdown: pageToMarkdown(pageOf(callout(3, "tip"))),
      allowLoss: [loss(1, "callout")],
    });
    expect(page.content).toEqual([base.content![1]]);
  });

  it("gives the parts of a copy new IDs even if the original changed", () => {
    const base = pageOf({
      type: "callout",
      attrs: { id: id(1), kind: "tip" },
      content: [paragraph(2, "Ein Hinweis zum Kopieren")],
    });
    const markdown = pageToMarkdown(base);
    const { changes, page } = succeed({
      base,
      markdown: `${markdown.replace("Kopieren", "Ändern")}\n${markdown}`,
    });
    expect(changes.map(({ change }) => change)).toEqual([
      "changed",
      "added",
      "added",
    ]);
    expect(blocksOf(page).size).toBe(4);
    expect(changes[0]!.id).toBe(id(2));
  });

  it("keeps an ID that only its new place inside of a copy has", () => {
    const image = { type: "image", attrs: { id: id(3), file: "f" } };
    const base = pageOf(
      {
        type: "callout",
        attrs: { id: id(1), kind: "tip" },
        content: [paragraph(2, "a")],
      },
      image,
    );
    const open = `:::callout{#${id(1)} kind="tip"}\na\n`;
    const { changes } = succeed({
      base,
      markdown: `${open}:::\n\n${open}\n::image[]{#${id(3)} file="f"}\n:::`,
    });
    expect(changes).toContainEqual({
      change: "moved",
      id: id(3),
      type: "image",
    });
  });

  it("finds blocks whose directive lost its ID", () => {
    const base = examplePage();
    const markdown = pageToMarkdown(base).replaceAll(
      /(::(?!unsupported)[a-z]+(?:\[.*\])?\{)#block\d+ ?/g,
      "$1",
    );
    expect(markdown.match(/#block/g)).toHaveLength(2);
    expect(succeed({ base, markdown }).page).toEqual(base);
  });

  it("does not take an ID that nobody gave out", () => {
    const base = pageOf(paragraph(1, "a"));
    const { page } = succeed({
      base,
      markdown: 'a\n\n::image[]{#madeup000001 file="f"}',
    });
    const image = page.content![1] as UnknownNode;
    expect(image.attrs!.id).not.toBe("madeup000001");
  });

  it("leaves a block its ID when a directive names it", () => {
    const base = pageOf(paragraph(1, "a"), paragraph(2, "b"));
    const { page, changes } = succeed({
      base,
      markdown: `a\n\n:::callout{#${id(2)}}\nc\n:::\n\nb`,
    });
    expect(changes).toHaveLength(2);
    expect(page.content!.toSpliced(1, 1)).toEqual(base.content);
  });

  it("converts blocks", () => {
    const base = pageOf(
      {
        ...paragraph(1, "Ein Titel"),
        type: "heading",
        attrs: { id: id(1), level: 2 },
      },
      {
        type: "bulletList",
        attrs: { id: id(2) },
        content: [
          {
            type: "listItem",
            attrs: { id: id(3) },
            content: [paragraph(4, "eins")],
          },
          {
            type: "listItem",
            attrs: { id: id(5) },
            content: [paragraph(6, "zwei")],
          },
        ],
      },
    );
    const { changes } = succeed({
      base,
      markdown: "Ein Titel\n\n1. eins\n2. zwei",
    });
    expect(changes).toEqual([
      { change: "converted", id: id(1), type: "paragraph", from: "heading" },
      {
        change: "converted",
        id: id(2),
        type: "orderedList",
        from: "bulletList",
      },
    ]);
  });

  it("keeps the stored spelling and the order of attributes from the database", () => {
    const base = pageOf(
      {
        type: "paragraph",
        attrs: { color: "red", id: id(1), align: "right" },
        content: [
          { ...text("a"), marks: [{ type: "italic" }, { type: "bold" }] },
          { ...text("b"), marks: [{ type: "bold" }, { type: "italic" }] },
        ],
      },
      paragraph(2, "c"),
    );
    const markdown = pageToMarkdown(base).replace("c\n", "c d\n");
    const { page } = succeed({ base, markdown });
    expect(page.content![0]).toBe(base.content![0]);
  });

  it("handles unknown blocks without an ID", () => {
    const poll = (question: string, label = "gleich"): UnknownNode => ({
      type: "poll",
      attrs: { question },
      content: [text(label)],
    });
    const base = pageOf(
      poll("1"),
      paragraph(1, "a"),
      poll("2"),
      poll("3", "x"),
    );
    const markdown = pageToMarkdown(base);
    expect(
      succeed({ base, markdown: `neu\n\n${markdown}` }).page.content,
    ).toEqual([expect.anything(), ...base.content!]);
    const label = "::unsupported[poll: gleich]\n\n";
    const less = markdown.replace(label, "");
    const lost: Loss = { id: null, kind: "unsupported" };
    expect(failWith({ base, markdown: less })).toMatchObject({
      losses: [lost],
    });
    const { page } = succeed({ base, markdown: less, allowLoss: [lost] });
    expect(page.content).toEqual(base.content!.slice(1));
    const copied = succeed({ base, markdown: `${markdown}\n${label}` });
    expect(copied.page.content!.at(-1)).toEqual(poll("1"));
  });
});

describe("tables", () => {
  const cell = (value: string, attrs?: object, type = "tableCell") => ({
    type,
    ...(attrs && { attrs }),
    content: [text(value)],
  });
  const row = (number: number, ...content: object[]): UnknownNode => ({
    type: "tableRow",
    attrs: { id: id(number) },
    content,
  });
  const base = pageOf({
    type: "table",
    attrs: { id: id(1) },
    content: [
      row(
        2,
        cell("Name", undefined, "tableHeader"),
        cell("Preis", { colwidth: [90] }, "tableHeader"),
      ),
      row(3, cell("Apfel"), cell("1", { colwidth: [90] })),
      row(4, cell("Birne"), cell("2", { align: "right", colwidth: [90] })),
      row(5, cell("Kirsche"), cell("3", { colwidth: [90] })),
    ],
  });

  it("changes one cell", () => {
    const { changes } = expectOnly([4], edit(base, ["| 2 |", "| 20 |"]), {
      base,
    });
    expect(changes).toEqual([
      { change: "changed", id: id(4), type: "tableRow" },
    ]);
  });

  it("keeps what single cells have at their row when a row is added", () => {
    const markdown = edit(base, [
      "| Apfel | 1 |",
      "| Apfel | 1 |\n| Nuss | 9 |",
    ]);
    const { changes, page } = expectOnly([], markdown, { base });
    expect(changes).toMatchObject([{ change: "added", type: "tableRow" }]);
    expect((page.content![0] as UnknownNode).content![2]).toMatchObject({
      content: [{ type: "tableCell" }, { attrs: { colwidth: [90] } }],
    });
  });

  it("reports the form of a single cell that goes with its row", () => {
    const markdown = edit(base, ["| Birne | 2 |\n", ""]);
    expect(failWith({ base, markdown })).toMatchObject({
      losses: [loss(1, "table")],
    });
    const allowLoss = [loss(1, "table")];
    const { changes } = expectOnly([4], markdown, { base, allowLoss });
    expect(changes).toEqual([
      { change: "removed", id: id(4), type: "tableRow" },
    ]);
  });

  it("reports missing widths, but not other ones", () => {
    const start = ':::table{widths="auto,90" cells="B3:align=right"}\n';
    const none = edit(base, [start, ""]).replace(":::", "");
    expect(failWith({ base, markdown: none })).toMatchObject({
      losses: [loss(1, "table")],
    });
    const other = edit(base, ['"auto,90"', '"auto,120"']);
    expect(succeed({ base, markdown: other }).losses).toEqual([]);
  });
});
