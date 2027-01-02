import { describe, expect, it } from "vitest";
import { markdownToPage } from "./read";
import { pageToMarkdown } from "./write";
import { buildTree } from "./match-tree";
import { trimBlanks, trimEnds } from "./trim-ends";
import type { Inline, Page } from "./types";

const text = (value: string, marks?: object[]) =>
  ({ type: "text", text: value, ...(marks && { marks }) }) as Inline;
const paragraph = (...content: Inline[]) => ({
  type: "paragraph",
  attrs: {},
  content,
});
const markdown = (...content: object[]) =>
  pageToMarkdown({ formatVersion: 1, type: "doc", content } as unknown as Page);

/** What the blocks of a page are compared by. */
const markdownToPageKeys = (value: string) =>
  buildTree([paragraph(text(value))] as never, new Map());

describe("whitespace at the end", () => {
  it("is gone from paragraphs, headings, items, cells and quotes", () => {
    const written = markdown(
      paragraph(text("Absatz "), { type: "hardBreak" }),
      { type: "heading", attrs: { level: 2 }, content: [text("Titel\t")] },
      {
        type: "bulletList",
        attrs: {},
        content: ["eins ", "zwei "].map((value) => ({
          type: "listItem",
          content: [paragraph(text(value))],
        })),
      },
      { type: "blockquote", content: [paragraph(text("Zitat "))] },
      {
        type: "table",
        content: [
          {
            type: "tableRow",
            content: ["a ", "b "].map((value) => ({
              type: "tableHeader",
              content: [text(value)],
            })),
          },
        ],
      },
    );
    expect(written).toContain("&#x20;");
    const trimmed = trimEnds(written);
    expect(trimmed).not.toMatch(/&#x|:br/);
    expect(trimmed).toContain(
      "Absatz\n\n## Titel\n\n- eins\n- zwei\n\n> Zitat",
    );
    expect(trimmed).toContain("| a | b |");
    expect(markdownToPage(trimmed).ok).toBe(true);
  });

  it("stays at the start, in the middle, in code and where it was written as text", () => {
    for (const kept of [
      "&#x20;Anfang und Mitte",
      "a&#x20;\\\nb",
      "a:br[]\nb",
      "```\nx &#x20;\n\ny:br[]\n```",
      "~~~~\n```\nz&#x20;\n~~~~",
      "`x&#x20;`",
      "Wörtlich \\:br[]",
      "Wörtlich \\&#x20;",
      "- &#x20;",
    ]) {
      expect(trimEnds(kept), kept).toBe(kept);
    }
  });
});

describe("whitespace at the end of a very long text", () => {
  // Patterns that backtrack take minutes on these.
  const long = 400_000;
  const blanks = " ".repeat(long);

  it("takes linear time", () => {
    const started = performance.now();
    for (const text of [
      `a${blanks}b`,
      `a${"&#x20;".repeat(long / 6)}b`,
      `a${" &#x20;".repeat(long / 7)}b`,
      `| a${blanks}b | c |`,
      `| a${"&#x20;".repeat(long / 6)}b |`,
      `>${blanks}x&#x20;`,
      `>${blanks}-${blanks}x`,
      `-${blanks}&#x20;`,
      `- [ ]${blanks}x${blanks}`,
    ]) {
      trimEnds(text);
    }
    trimBlanks(`${blanks}b`);
    markdownToPageKeys(`a${blanks}b`);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
