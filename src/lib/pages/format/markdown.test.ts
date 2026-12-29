import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canonical } from "./canonical";
import { examplePage } from "./example-page";
import { assignBlockIds } from "./ids";
import {
  MAX_BLOCKS,
  MAX_DEPTH,
  MAX_INLINE_LITERAL,
  MAX_MARKDOWN_BYTES,
  MAX_PARAGRAPH_SYNTAX,
} from "./limits";
import { markdownToPage } from "./read";
import { roundTrip } from "./round-trip";
import {
  FORMAT_VERSION,
  type Inline,
  type Mark,
  type Page,
  type UnknownNode,
} from "./types";
import { checkPage, type SchemaName } from "./validate";
import { pageToMarkdown } from "./write";
import type { Titles } from "./write-inline";

const read = (markdown: string, schema?: SchemaName) => {
  const result = markdownToPage(markdown, schema);
  if (!result.ok) throw new Error(result.error.code);
  // Whatever an author writes becomes a valid page.
  expect(checkPage(assignBlockIds(result.page), schema).ok).toBe(true);
  return result;
};
const blocks = (markdown: string, schema?: SchemaName) =>
  read(markdown, schema).page.content;
const codes = (markdown: string, schema?: SchemaName) =>
  read(markdown, schema).notes.map(({ code }) => code);
const error = (markdown: string) => {
  const result = markdownToPage(markdown);
  return result.ok ? undefined : result.error;
};

const text = (value: string, ...marks: (Mark["type"] | Mark)[]) => ({
  type: "text" as const,
  text: value,
  ...(marks.length > 0 && {
    marks: marks.map((mark) =>
      typeof mark === "string" ? ({ type: mark } as Mark) : mark,
    ),
  }),
});
const paragraph = (...content: (Inline | string)[]): UnknownNode => ({
  type: "paragraph",
  ...(content.length > 0 && {
    content: content.map((it) => (typeof it === "string" ? text(it) : it)),
  }),
});
/** Writes blocks after giving each an ID. */
const write = (content: UnknownNode[], titles?: Titles) => {
  const page = assignBlockIds({
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content,
  });
  const result = checkPage(page);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  return pageToMarkdown(result.page, titles).trimEnd();
};
/** Checks the spelling and that it reads as the same blocks. */
const both = (content: UnknownNode[], markdown: string) => {
  expect(write(content)).toBe(markdown);
  const page = { type: "doc", content };
  expect(blocks(markdown)).toEqual(canonical(page).content);
};

const TITLES: Titles = (kind) =>
  ({
    page: "Plan [Entwurf]",
    task: "Aufgabe | 1",
    project: "Projekt *A*",
    file: "bericht_final.pdf",
    base: "Kontakte",
    app: "Lager",
    board: "Entwurf",
    account: "Anna",
  })[kind as string];

describe("example page", () => {
  // Profile 1 is part of the API: a difference here breaks clients. The file is only ever changed by hand.
  it("keeps the spelling of profile 1", () => {
    const file = new URL("./example-page.md.txt", import.meta.url);
    expect(pageToMarkdown(examplePage(), TITLES)).toBe(
      readFileSync(file, "utf8"),
    );
  });

  it("comes back the same, with the unknown types as placeholders", () => {
    const page = examplePage();
    const { actual, expected, notes, check } = roundTrip(page, {
      titles: TITLES,
    });
    expect(actual).toEqual(expected);
    expect(notes).toEqual([]);
    expect(check.ok).toBe(true);
  });

  it("names the place and ID of each unknown block", () => {
    const { page, placeholders } = read(pageToMarkdown(examplePage()));
    expect(placeholders).toEqual([
      { id: "block0000003", path: ["content", 2] },
      { id: "block0000042", path: ["content", 19] },
    ]);
    expect(page.content![19]).toEqual({
      type: "unsupported",
      attrs: { id: "block0000042", label: "poll: Morgen" },
    });
    // It keeps its Markdown, so it can be compared with the version that was read.
    expect(pageToMarkdown(assignBlockIds(page) as Page)).toContain(
      "::unsupported[poll: Morgen]{#block0000042}",
    );
  });
});

describe("spelling", () => {
  it("writes a break inside a cell and at the edge as a directive", () => {
    const hardBreak = { type: "hardBreak" as const };
    both(
      [paragraph("a", hardBreak, "b"), paragraph(hardBreak, "a", hardBreak)],
      "a\\\nb\n\n:br[]a:br[]",
    );
    const cell = (type: string, ...content: (Inline | string)[]) => ({
      ...paragraph(...content),
      type,
    });
    both(
      [
        {
          type: "table",
          content: [
            { type: "tableRow", content: [cell("tableHeader", "A | B")] },
            {
              type: "tableRow",
              content: [
                cell("tableCell", "a", hardBreak, text("b|c", "code"), "\\|"),
              ],
            },
            { type: "tableRow", content: [cell("tableCell")] },
          ],
        },
      ],
      "| A \\| B |\n| --- |\n| a:br[]`b\\|c`\\\\\\| |\n|  |",
    );
  });

  it("writes empty blocks", () => {
    both([paragraph()], "::blank");
    both([{ type: "heading", attrs: { level: 2 } }], "##");
    both([{ type: "codeBlock" }], "```\n```");
    both(
      [
        {
          type: "bulletList",
          content: [{ type: "listItem", content: [paragraph()] }],
        },
        {
          type: "taskList",
          content: [
            { type: "taskItem", content: [paragraph()] },
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [paragraph(), paragraph("x")],
            },
          ],
        },
      ],
      "- ::blank\n\n* [ ]\n* [x]\n\n  x",
    );
    expect(write([])).toBe("");
    expect(read("").page).toEqual({
      formatVersion: FORMAT_VERSION,
      type: "doc",
    });
  });

  it("nests lists and tells neighbours apart", () => {
    const list = (type: string, ...items: UnknownNode[][]) => ({
      type,
      content: items.map((content) => ({ type: "listItem", content })),
    });
    both(
      [
        list(
          "bulletList",
          [
            paragraph("a"),
            list("orderedList", [paragraph("b")], [paragraph("c")]),
          ],
          [paragraph("d"), paragraph("e")],
        ),
        list("bulletList", [paragraph("f")]),
        list("orderedList", [paragraph("g")]),
        list("orderedList", [paragraph("h")]),
      ],
      "- a\n  1. b\n  2. c\n- d\n\n  e\n\n* f\n\n1. g\n\n1) h",
    );
  });

  it("writes the style of a paragraph around it and of a task inside", () => {
    const attrs = { color: "red" };
    both(
      [
        { ...paragraph("a"), attrs },
        {
          type: "taskList",
          content: [
            { type: "taskItem", content: [{ ...paragraph("b"), attrs }] },
          ],
        },
      ],
      ':::style{color="red"}\na\n:::\n\n- [ ] :style[b]{color="red"}',
    );
  });

  it("makes the outer fence longer than any inside", () => {
    const code = { type: "codeBlock", content: [text(":::note\n::::\n```")] };
    const column = { type: "column", content: [code] };
    const markdown = write([
      {
        type: "columns",
        attrs: { id: "abcdefghijkl" },
        content: [column, column],
      },
    ]);
    expect(markdown.split("\n").slice(0, 7)).toEqual([
      "::::::columns{#abcdefghijkl}",
      ":::::column",
      "````",
      ":::note",
      "::::",
      "```",
      "````",
    ]);
    expect(blocks(markdown)).toMatchObject([
      { type: "columns", content: [{ content: [code] }, { content: [code] }] },
    ]);
  });

  it("writes what single cells have different", () => {
    const cell = (type: string, attrs?: object) => ({ type, attrs });
    const table = {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            cell("tableCell", { colwidth: [120] }),
            cell("tableCell", { align: "left" }),
          ],
        },
        {
          type: "tableRow",
          content: [
            cell("tableCell", { colwidth: [80] }),
            cell("tableHeader", { align: "right" }),
          ],
        },
      ],
    };
    const markdown = write([table]);
    expect(markdown.split("\n")[0]).toBe(
      ':::table{header="none" widths="120,auto" cells="A2:width=80 B2:header=yes B2:align=right"}',
    );
    expect(blocks(markdown)).toEqual([JSON.parse(JSON.stringify(table))]);
  });

  it("escapes only what would mean something", () => {
    const plain =
      "Um 10:30 kostet snake_case_name 5 € + 2 – R&D, a:b, C# und #1 (50 %)!";
    both([paragraph(plain)], plain);
    both(
      [paragraph("1. *a* [b](c) <b> &amp; https://a.b a@example.org :u[x] \\")],
      "1\\. \\*a\\* \\[b\\](c) \\<b> \\&amp; https\\://a.b a\\@example.org :u\\[x\\] \\\\",
    );
    const link = { type: "link" as const, attrs: { href: "https://a.b/c_d" } };
    both(
      [paragraph(text("https://a.b/c_d", link))],
      "[https://a.b/c_d](https://a.b/c_d)",
    );
  });

  it("keeps marks next to letters and spaces with character references", () => {
    both(
      [paragraph("a", text("(b) ", "bold"), "c")],
      "&#x61;**(b)&#x20;**&#x63;",
    );
  });

  it("writes code as a directive where backticks cannot keep it", () => {
    both([paragraph(text("a]", "code", "underline"))], ":u[:code[a\\]]]");
    both(
      [paragraph({ type: "hardBreak", marks: [{ type: "code" }] })],
      ":code[:br[]]",
    );
    const long = "x".repeat(MAX_INLINE_LITERAL + 1);
    expect(blocks(write([paragraph(text(long, "code"))]))).toEqual([
      paragraph(text(long, "code")),
    ]);
  });

  it("keeps thousands of brackets in a label", () => {
    const content = [paragraph(text("[\\]".repeat(1_000), "underline"))];
    expect(blocks(write(content))).toEqual(content);
  });

  it("does not let a title break out, and has one for unknown objects", () => {
    const mention: Inline = { type: "mention", attrs: { account: "a-1" } };
    expect(write([paragraph(mention)])).toBe(
      ':mention[Keine Berechtigung]{account="a-1"}',
    );
    const markdown = write(
      [paragraph(mention, "x")],
      () => ' ]{account="b"}\n\n# **a** ` ',
    );
    expect(markdown).toBe(
      ':mention[\\]{account="b"} # \\*\\*a\\*\\* \\`]{account="a-1"}x',
    );
    expect(blocks(markdown)).toEqual([paragraph(mention, "x")]);
  });

  it("names the smallest block with an ID around something unknown", () => {
    const glow = { ...text("a"), marks: [{ type: "glow" }] };
    const row = (...content: unknown[]) => ({
      type: "tableRow",
      content: [{ type: "tableHeader", content }],
    });
    const id = "abcdefghijkl";
    const table = { type: "table", attrs: { id }, content: [row(glow), row()] };
    expect(write([table])).toBe(`::unsupported[table: a]{#${id}}`);
    const list = {
      type: "taskList",
      content: [
        {
          type: "taskItem",
          content: [{ type: "paragraph", attrs: { id }, content: [glow] }],
        },
      ],
    };
    const markdown = `- [ ] :unsupported[paragraph: a]{#${id}}`;
    expect(write([list])).toBe(markdown);
    expect(read(markdown).placeholders).toEqual([
      { id, path: ["content", 0, "content", 0, "content", 0] },
    ]);
  });
});

describe("reading", () => {
  it("takes IDs as they stand, so that a repeated one can be seen", () => {
    const file = '::file[x]{#abcdefghijkl file="f"}';
    const { page } = read(`${file}\n\n${file}\n\n::blank`);
    const ids = (nodes = page.content!) => nodes.map(({ attrs }) => attrs?.id);
    expect(ids()).toEqual(["abcdefghijkl", "abcdefghijkl", undefined]);
    const [first, second, third] = ids(assignBlockIds(page).content);
    expect(first).toBe("abcdefghijkl");
    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("turns foreign images into links and drops addresses that are not allowed", () => {
    const { page, notes } = read(
      "[a](javascript:alert(1)) ![b](https://a.b/c.png)\n\n![](data:x)",
    );
    const href = "https://a.b/c.png";
    expect(page.content).toEqual([
      paragraph("a ", text("b", { type: "link", attrs: { href } })),
      paragraph("data:x"),
    ]);
    expect(notes).toEqual([
      { code: "address_removed", line: 1, value: "javascript:alert(1)" },
      { code: "image_as_link", line: 1, value: href },
      { code: "address_removed", line: 3, value: "data:x" },
    ]);
    expect(codes('::bookmark[x]{href="//evil.example"}')).toEqual([
      "address_removed",
    ]);
    expect(codes(':web[x]{href="data:x"}')).toEqual(["address_removed"]);
  });

  it("keeps HTML, footnotes and unknown directives as text", () => {
    const markdown =
      "<div>\n*a*\n</div>\n\nb<br>[^1]\n\n[^1]: note\n\n:x[y]{z}\n\n:::foo[T]\n**c**\n:::";
    const { page, notes } = read(markdown);
    expect(page.content).toEqual([
      paragraph(
        "<div>",
        { type: "hardBreak" },
        "*a*",
        { type: "hardBreak" },
        "</div>",
      ),
      paragraph("b<br>[^1]"),
      paragraph("[^1]: note"),
      paragraph(":x[y]{z}"),
      paragraph(":::foo[T]"),
      paragraph(text("c", "bold")),
      paragraph(":::"),
    ]);
    expect(notes.map(({ code, line }) => [code, line])).toEqual([
      ["html_as_text", 1],
      ["html_as_text", 5],
      ["footnote_as_text", 5],
      ["footnote_as_text", 7],
      ["unknown_directive", 9],
      ["unknown_directive", 11],
    ]);
  });

  it("does not take blocks of a page in the smaller schema", () => {
    const markdown =
      ':::callout{kind="tip"}\na\n:::\n\n::file[x]{file="f"}\n\n::unsupported[x]{#abcdefghijkl}';
    const { page, notes, placeholders } = read(markdown, "text");
    expect(page.content).toEqual([
      paragraph(':::callout{kind="tip"}'),
      paragraph("a"),
      paragraph(":::"),
      paragraph('::file[x]{file="f"}'),
      paragraph("::unsupported[x]{#abcdefghijkl}"),
    ]);
    expect(placeholders).toEqual([]);
    expect(notes.map(({ code }) => code)).toEqual(
      Array(3).fill("unknown_directive"),
    );
    // Style and objects in the text are part of it.
    const small = ':::style{color="red"}\n:u[a] :ref[b]{task="t"}\n:::';
    expect(codes(small, "text")).toEqual([]);
    expect(blocks(small, "text")).toEqual(blocks(small));
  });

  it("notes what a directive cannot say, and keeps its content", () => {
    expect(codes('::image[a]{file="f" width="200" onload="x"}')).toEqual([
      "attribute_ignored",
      "attribute_ignored",
    ]);
    expect(codes("::image[a]")).toEqual(["invalid_directive"]);
    for (const markdown of [
      '::form[a]{base="b"}',
      '::form[a]{form="f"}',
      '::button[a]{base="b" field="f"}',
      '::button{base="b" field="f" entry="e"}',
      `::button[${"a".repeat(201)}]{base="b" field="f" entry="e"}`,
    ]) {
      expect(codes(markdown), markdown).toEqual(["invalid_directive"]);
    }
    expect(codes(':ref[a]{page="p" task="t"}')).toEqual(["invalid_directive"]);
    expect(codes(':color[a]{text="#fff"}')).toEqual(["attribute_ignored"]);
    const single = read("::::columns\n:::column\na\n:::\n::::");
    expect(single.page.content).toEqual([paragraph("a")]);
    expect(single.notes[0]!.code).toBe("invalid_directive");
    expect(blocks(":::callout\n:::")).toEqual([
      { type: "callout", attrs: { kind: "note" }, content: [paragraph()] },
    ]);
  });

  it("notes every part of a table that has no effect", () => {
    const table = (attributes: string) =>
      codes(`:::table{${attributes}}\n| a | b |\n| - | - |\n| c | d |\n:::`);
    expect(
      table(
        'header="both" widths="120,auto" cells="B2:align=right A1:width=9"',
      ),
    ).toEqual([]);
    for (const attribute of [
      'header="left"',
      'header=""',
      'widths="wide"',
      'widths="0"',
      'widths=""',
      'widths="1,2,3"',
      'cells=""',
      'cells="B2:align=top"',
      'cells="B2:width=x"',
      'cells="b2:align=left"',
      'cells="B2"',
      'cells="B2:align=left,A1:align=left"',
      'cells="Z99:align=right"',
      'cells="C1:align=right"',
      'cells="A3:align=right"',
      'cells="A0:align=right"',
      'cells="A1:align=left A1:align=right"',
      'rows="2"',
    ]) {
      expect([attribute, table(attribute)]).toEqual([
        attribute,
        ["attribute_ignored"],
      ]);
    }
  });

  it("notes everything else it leaves out", () => {
    expect(codes("```js x\n```")).toEqual(["code_info_ignored"]);
    expect(codes("[a]: https://a.b")).toEqual(["definition_ignored"]);
    expect(codes("a\u0007b")).toEqual(["characters_removed"]);
    expect(codes("1. [ ] a")).toEqual(["number_ignored"]);
    const { notes, omittedNotes } = read("<b>\n\n".repeat(150));
    expect([notes.length, omittedNotes]).toEqual([100, 50]);
  });

  it("reads what authors write besides the profile", () => {
    const link = (value: string, href: string) =>
      text(value, { type: "link", attrs: { href } });
    expect(blocks("**https://a.b/c.** und www.a.b, x@example.org")).toEqual([
      paragraph(
        {
          ...text("https://a.b/c"),
          marks: [
            { type: "link", attrs: { href: "https://a.b/c" } },
            { type: "bold" },
          ],
        },
        text(".", "bold"),
        " und ",
        link("www.a.b", "http://www.a.b"),
        ", ",
        link("x@example.org", "mailto:x@example.org"),
      ),
    ]);
    expect(blocks("\uFEFFa\r\nb\n\n[c][d]\n\n[d]: /x")).toEqual([
      paragraph("a b"),
      paragraph(link("c", "/x")),
    ]);
    expect(blocks("- [ ] a\n- b\n- # c")).toMatchObject([
      { type: "taskList", content: [{ type: "taskItem" }] },
      {
        type: "bulletList",
        content: [
          { content: [paragraph("b")] },
          { content: [paragraph(), { type: "heading" }] },
        ],
      },
    ]);
    expect(blocks("|a|\n|-|\n|b|c|")).toMatchObject([
      { content: [{ content: [{}, {}] }, { content: [{}, {}] }] },
    ]);
  });
});

describe("limits", () => {
  it("names the limit a text exceeds and the line", () => {
    expect(error("a".repeat(MAX_MARKDOWN_BYTES + 1))).toEqual({
      code: "markdown_too_large",
      limit: MAX_MARKDOWN_BYTES,
    });
    const deep = { code: "too_deep", line: 3, limit: MAX_DEPTH };
    expect(error(`a\n\n${"> ".repeat(MAX_DEPTH)}a`)).toEqual(deep);
    expect(error(`a\n\n${"> ".repeat(1_000)}a`)).toEqual(deep);
    expect(error("> ".repeat(MAX_DEPTH - 1) + "a")).toBeUndefined();
    expect(error("a\n\n".repeat(MAX_BLOCKS + 1))).toEqual({
      code: "too_many_blocks",
      line: 2 * MAX_BLOCKS + 1,
      limit: MAX_BLOCKS,
    });
    expect(error(`a\n\n${"- a\n".repeat(MAX_BLOCKS)}`)).toEqual({
      code: "too_many_blocks",
      line: MAX_BLOCKS / 2 + 3,
      limit: MAX_BLOCKS,
    });
    expect(error("> a\n\n".repeat(MAX_BLOCKS))).toEqual({
      code: "too_many_blocks",
      line: MAX_BLOCKS + 1,
      limit: MAX_BLOCKS,
    });
    expect(error(`a\n\n${"*a* ".repeat(MAX_PARAGRAPH_SYNTAX)}`)).toEqual({
      code: "paragraph_too_complex",
      line: 3,
      limit: MAX_PARAGRAPH_SYNTAX,
    });
    expect(error("> a\n" + "a\n".repeat(5_000))).toEqual({
      code: "too_complex",
      line: expect.any(Number),
    });
  });

  it("counts cells before it fills up rows", () => {
    const table = `${"|a".repeat(3_000)}|\n|${"-|".repeat(3_000)}\n`;
    expect(error(table + "|b|\n".repeat(3_000))).toEqual({
      code: "too_many_blocks",
      line: 1,
      limit: MAX_BLOCKS,
    });
  });
});

/** What the check of a page accepts, Markdown must bring back. */
describe("pages at a limit", () => {
  const check = (content: UnknownNode[]) =>
    checkPage(
      assignBlockIds({ formatVersion: FORMAT_VERSION, type: "doc", content }),
    );
  const comesBack = (content: UnknownNode[], titles?: Titles) => {
    const result = check(content);
    if (!result.ok) throw new Error(JSON.stringify(result.issues));
    const { actual, expected, notes } = roundTrip(result.page, { titles });
    expect(actual).toEqual(expected);
    expect(notes).toEqual([]);
  };

  /** Each bold text begins and ends once. */
  const full = Array.from({ length: MAX_PARAGRAPH_SYNTAX }, (_, index) =>
    index % 2 === 0 ? text("a") : text("(b)", "bold"),
  );
  const more = [
    ...full,
    text(" "),
    { type: "mention" as const, attrs: { account: "a-1" } },
  ];
  const cell = (content: Inline[]) => ({
    type: "table",
    content: [{ type: "tableRow", content: [{ type: "tableCell", content }] }],
  });
  const details = (content: Inline[]) => ({
    type: "details",
    content: [
      { type: "detailsSummary", content },
      { type: "detailsContent", content: [paragraph()] },
    ],
  });
  it.each<[string, (content: Inline[]) => UnknownNode, Inline[]]>([
    ["paragraph", (content) => paragraph(...content), more],
    [
      "heading",
      (content) => ({ type: "heading", attrs: { level: 1 }, content }),
      more,
    ],
    ["cell", cell, more],
    ["title of a details block", details, [...full, text("c", "italic")]],
  ])("a %s with the most marks", (_, block, above) => {
    comesBack([block(full)]);
    const result = check([paragraph(), block(above)]);
    expect(result).toEqual({
      ok: false,
      issues: [
        {
          code: "paragraph_too_complex",
          path: expect.arrayContaining(["content", 1]),
          blockId: expect.any(String),
          limit: MAX_PARAGRAPH_SYNTAX,
        },
      ],
    });
  });

  it("the most blocks, as items below a long code block", () => {
    const items = (count: number) => [
      { type: "codeBlock", content: [text("a\n".repeat(20_000))] },
      {
        type: "bulletList",
        content: Array.from({ length: count }, () => ({
          type: "listItem",
          content: [paragraph("b")],
        })),
      },
    ];
    comesBack(items(MAX_BLOCKS / 2 - 1));
    expect(check(items(MAX_BLOCKS / 2))).toMatchObject({
      issues: [{ code: "too_many_blocks", limit: MAX_BLOCKS }],
    });
  });

  it("the most blocks, as quotes on their own and in items", () => {
    const quote = { type: "blockquote", content: [paragraph("b")] };
    const code = {
      type: "codeBlock",
      content: [text("> a\n".repeat(20_000))],
    };
    comesBack([
      code,
      ...Array.from({ length: MAX_BLOCKS / 2 - 1 }, () => quote),
    ]);
    const item = { type: "listItem", content: [paragraph("a"), quote] };
    const count = Math.floor((MAX_BLOCKS - 1) / 4);
    comesBack([
      {
        type: "bulletList",
        content: Array.from({ length: count }, () => item),
      },
    ]);
  });

  it("the most levels, each with a column and a style", () => {
    const nested = (levels: number) => {
      let block: UnknownNode = { ...paragraph("a"), attrs: { color: "red" } };
      for (let level = 1; level < levels; level++) {
        const column = (content: UnknownNode) => ({
          type: "column",
          content: [content],
        });
        block = {
          type: "columns",
          content: [column(block), column(paragraph())],
        };
      }
      return [block];
    };
    comesBack(nested(MAX_DEPTH));
    expect(check(nested(MAX_DEPTH + 1))).toMatchObject({
      issues: [{ code: "too_deep", limit: MAX_DEPTH }],
    });
  });

  it("any length and any number of characters that need an escape", () => {
    const odd = "a_b:c! & <d *e* [f] `g` \\ ".repeat(300);
    const link = { type: "link" as const, attrs: { href: "/a", title: odd } };
    const image = { file: "f", alt: odd, caption: odd };
    comesBack([
      paragraph(odd),
      paragraph(text(odd, "underline"), text("x", link)),
      { type: "heading", attrs: { level: 1 }, content: [text(odd)] },
      cell([text(odd)]),
      details([text(odd)]),
      { type: "image", attrs: image },
      paragraph({ type: "weblink", attrs: { href: "/a", title: odd } }),
    ]);
  });

  it("any number of line breaks, also inside of a mark", () => {
    const lines = (...types: Mark["type"][]) =>
      Array.from({ length: 2_501 }, (_, index): Inline => {
        const marks = types.map((type) => ({ type }) as Mark);
        return index % 2 === 0
          ? { type: "text", text: "-10:30 some_name", marks }
          : { type: "hardBreak", marks };
      });
    comesBack([
      paragraph(...lines()),
      paragraph(...lines("bold", "underline")),
    ]);
  });

  it("titles of any length, which it cuts", () => {
    const refs = Array.from({ length: 100 }, (): Inline => ({
      type: "reference",
      attrs: { kind: "page", target: "p" },
    }));
    comesBack([paragraph(...refs)], () => "]_".repeat(5_000));
    const markdown = write([paragraph(refs[0]!)], () => "a".repeat(501));
    expect(markdown).toBe(`:ref[${"a".repeat(499)}…]{page="p"}`);
    const unknown = { type: "poll", content: [text("a_b".repeat(100_000))] };
    expect(write([unknown]).length).toBeLessThan(600);
  });
});

describe("the text for a target without a title", () => {
  it("says whether it is deleted, and older text reads the same", () => {
    const mention: Inline = { type: "mention", attrs: { account: "a-1" } };
    expect(write([paragraph(mention)], () => null)).toBe(
      ':mention[Gelöscht]{account="a-1"}',
    );
    expect(blocks(':mention[nicht verfügbar]{account="a-1"}')).toEqual([
      paragraph(mention),
    ]);
  });
});

it("keeps the kind and colour of a callout in both directions", () => {
  const markdown =
    ':::callout{#abcdefghijkl kind="success" color="purple"}\na\n:::';
  const { page } = read(markdown);
  expect(pageToMarkdown(assignBlockIds(page))).toBe(`${markdown}\n`);
  expect(page.content![0]).toMatchObject({
    attrs: { kind: "success", color: "purple" },
  });
});

it("drops an unknown kind or colour of a callout and stores no default colour", () => {
  const found = blocks(':::callout{kind="alarm" color="#fff"}\na\n:::');
  expect((found![0] as UnknownNode).attrs).toEqual({ kind: "note" });
});
