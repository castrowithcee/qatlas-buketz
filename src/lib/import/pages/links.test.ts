import { describe, expect, it } from "vitest";
import { markdownToPage } from "@/lib/pages/format/read";
import { buildCollection } from "./collection";
import { findLinks, rewriteLinks, type TargetIds } from "./links";
import { buildTargetIndex } from "./targets";

const collection = buildCollection(
  [
    "docs/a.md",
    "docs/b c.md",
    "docs/sub/README.md",
    "docs/sub/n.md",
    "other/n.md",
    "img/p.png",
    "img/q.pdf",
    "x.md",
  ].map((path) => ({ path, size: 1, directory: false })),
);
if (!collection.ok) throw new Error();
const index = buildTargetIndex(collection);
const ids: TargetIds = {
  pages: new Map(collection.pages.map((p, i) => [p.origin, `page${i}`])),
  files: new Map([
    ["img/p.png", "png"],
    ["img/q.pdf", "pdf"],
  ]),
  issues: new Map([["github:o/r#3", "task3"]]),
};
const pageId = (origin: string) => ids.pages.get(origin)!;

const find = (markdown: string) => {
  const result = findLinks(markdown, index, "docs/a.md");
  if (!result.ok) throw new Error();
  return result.findings.map((f) => [f.kind, f.target ?? f.reason, f.anchor]);
};
const rewrite = (markdown: string) => {
  const result = rewriteLinks(markdown, index, "docs/a.md", ids);
  if (!result.ok) throw new Error();
  expect(result.asCode).toBe(false);
  return result.markdown;
};
const types = (markdown: string) => {
  const result = markdownToPage(markdown);
  if (!result.ok) throw new Error();
  return JSON.stringify(result.page.content);
};

describe("findLinks", () => {
  it.each([
    ["[x](b%20c.md#Teil)", "page", "docs/b c.md", "Teil"],
    ["[x](<b c.md>)", "page", "docs/b c.md"],
    ["[x](sub)", "page", "docs/sub"],
    ["[x](sub/n)", "page", "docs/sub/n.md"],
    ["[x](../x.md)", "page", "x.md"],
    ["![x](../img/p.png)", "image", "img/p.png"],
    ["[x][r]\n\n[r]: ../img/q.pdf", "file", "img/q.pdf"],
    ["[[b c]]", "page", "docs/b c.md"],
    ["[[x|Text]]", "page", "x.md"],
    ["[[x#H]]", "page", "x.md", "H"],
    ["[[#H]]", "page", "docs/a.md", "H"],
    ["![[p.png|300]]", "image", "img/p.png"],
    ["[[n]]", "page", "ambiguous"],
    ["[[sub/n]]", "page", "docs/sub/n.md"],
    ["[[nix]]", "page", "dead"],
    ["![f](fehlt.png)", "image", "dead"],
    ["[x](https://github.com/O/r/issues/3)", "issue", "github:o/r#3"],
  ])("finds %j", (markdown, kind, target, anchor?) => {
    expect(find(markdown)).toEqual([[kind, target, anchor]]);
  });

  it.each([
    "`[[x]]`",
    "```\n[[x]] [a](x.md)\n```",
    "    [[x]]",
    "<div>\n[[x]]\n</div>",
    'a <span title="[[x]]">',
    "\\[[x]]",
    "[a](https://example.org)",
  ])("finds nothing in %j", (markdown) => {
    expect(find(markdown)).toEqual([]);
  });
});

describe("rewriteLinks", () => {
  it("makes references, keeping a text of its own", () => {
    expect(rewrite("[[x]] und [hier](../x.md)")).toBe(
      `:ref{page="${pageId("x.md")}"} und hier (:ref{page="${pageId("x.md")}"})`,
    );
    expect(rewrite("[[x|Mehr]]")).toBe(`Mehr (:ref{page="${pageId("x.md")}"})`);
    expect(types(rewrite("| a |\n|---|\n| [[x\\|y]] |"))).toContain(
      '"reference"',
    );
  });

  it("makes blocks of files and images that stand alone", () => {
    expect(rewrite("![[p.png]]")).toBe('::image[]{file="png"}');
    expect(rewrite('![Bild](../img/p.png "T")')).toBe(
      '::image[Bild]{file="png" caption="T"}',
    );
    const lines = rewrite("> Text\n> ![[p.png]]\n> Ende");
    expect(types(lines)).toContain('"image"');
    expect(types(rewrite("- ![[q.pdf]]"))).toContain('"file"');
  });

  it("makes a file reference inside text, a link or a task", () => {
    expect(rewrite("Siehe ![[p.png]] hier")).toBe(
      'Siehe :ref{file="png"} hier',
    );
    expect(rewrite("[![i](../img/p.png)](https://example.org)")).toBe(
      '[i (:ref{file="png"})](https://example.org)',
    );
    expect(rewrite("- [ ] ![[p.png]]")).toBe('- [ ] :ref{file="png"}');
  });

  it("refers to the task of an issue and leaves unknown ones", () => {
    expect(rewrite("https://github.com/o/r/issues/3")).toBe(
      ':ref{task="task3"}',
    );
    const unknown = "[x](https://github.com/o/r/issues/4)";
    expect(rewrite(unknown)).toBe(unknown);
  });

  it("leaves dead and ambiguous links as they are written", () => {
    expect(types(rewrite("[t](fehlt.md) [[n]]"))).toContain(
      "[t](fehlt.md) [[n]]",
    );
    expect(types(rewrite("![t](fehlt.png)"))).toContain("![t](fehlt.png)");
    expect(types(rewrite("[t][r]\n\n[r]: fehlt.md"))).toContain(
      "[t](fehlt.md)",
    );
  });

  it("removes definitions that are used up", () => {
    expect(rewrite("[x][r]\n\n[r]: ../x.md").trim()).toBe(
      `:ref{page="${pageId("x.md")}"}`,
    );
  });

  it.each([
    ':ref[t]{page="fremd"}',
    ':ref{task="fremd"}',
    ':mention[m]{account="fremd"}',
    '::file{file="fremd"}',
    '::image[a]{file="fremd"}',
    '::base{base="fremd"}',
    '::app{app="fremd" start="fremd"}',
    '::board{board="fremd"}',
    '::form{base="fremd" form="fremd"}',
    '::button[a]{base="fremd" field="fremd" entry="fremd"}',
    '::bookmark{page="fremd"}',
    "::unsupported{#abc}",
    'Text\n::file{file="fremd"}',
    '> - ::file{file="fremd"}',
    ':::callout\n::file{file="fremd"}\n:::',
    "- [ ] :unsupported[x]{#abc}",
    ':ref[:ref{page="fremd"}]{page="fremd"}',
    ':ref{a=":mention{account=fremd}"}',
    '| :ref{page="fremd"} |\n|---|',
    '\\\\:ref{page="fremd"}',
  ])("never lets %j name an object", (markdown) => {
    const page = types(rewrite(markdown));
    expect(page).not.toMatch(
      /"type":"(reference|mention|file|image|base|form|button|bookmark|unsupported)"/,
    );
  });

  it("leaves :page[…] as text, as reading does already", () => {
    const text = ':page[t]{id="fremd"}';
    expect(rewrite(text)).toBe(text);
    expect(types(text)).not.toContain('"reference"');
  });

  it("handles thousands of links", () => {
    const text = "[[x]] [a](b%20c.md) `[[x]]`\n\n".repeat(1_500);
    expect(rewrite(text)).toContain(":ref");
    const big = "Wort und [[x]] mehr Text ohne Ende.\n\n".repeat(2_000);
    expect(rewrite(big)).toContain(":ref");
  });
});
