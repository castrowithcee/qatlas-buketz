import { describe, expect, it, vi } from "vitest";
import { applyMarkdown } from "./apply";
import type { PageDraft } from "./read";
import type { Page, UnknownNode } from "./types";
import { pageToMarkdown } from "./write";

/** A reader with faults: it loses styles, cuts texts in two and drops the caption of images. */
vi.mock(import("./read"), async (importOriginal) => {
  const original = await importOriginal();
  const spoil = (node: UnknownNode): UnknownNode[] => {
    const { attrs = {}, content = [] } = node;
    if (node.type === "image") {
      return [{ ...node, attrs: { ...attrs, caption: "falsch" } }];
    }
    if (node.type === "paragraph") {
      const [text] = content as UnknownNode[];
      const [first, second] = text?.text?.split(" / ") ?? [];
      const cut = second ? [first, second] : [text?.text];
      return cut.map((part) => ({
        type: "paragraph",
        content: part ? [{ type: "text", text: part }] : [],
      }));
    }
    return [{ ...node, content: (content as UnknownNode[]).flatMap(spoil) }];
  };
  return {
    ...original,
    markdownToPage: (markdown, schema) => {
      const result = original.markdownToPage(markdown, schema);
      if (!result.ok) return result;
      const [page] = spoil(result.page as unknown as UnknownNode);
      return { ...result, page: page as unknown as PageDraft };
    },
  };
});

const paragraph = (id: string, text: string, attrs = {}): UnknownNode => ({
  type: "paragraph",
  attrs: { id: id.padEnd(12, "0"), ...attrs },
  content: [{ type: "text", text }],
});
const wrap = (type: string, id: string, ...content: UnknownNode[]) => ({
  type,
  attrs: { id: id.padEnd(12, "0"), ...(type === "callout" && { kind: "tip" }) },
  content,
});
const base = {
  formatVersion: 1,
  type: "doc",
  content: [
    paragraph("one", "bunt", { color: "red" }),
    paragraph("two", "links / rechts"),
    { type: "image", attrs: { id: "image0000000", file: "f", caption: "c" } },
    wrap(
      "callout",
      "callout",
      paragraph("three", "innen", { align: "right" }),
      paragraph("four", "oben / unten"),
      paragraph("five", "ändern"),
    ),
    wrap(
      "bulletList",
      "list",
      wrap("listItem", "itema", paragraph("six", "farbig", { color: "blue" })),
      wrap("listItem", "itemb", paragraph("seven", "auch ändern")),
    ),
    paragraph("eight", "Ende"),
  ],
} as Page;

describe("a fault of the converter", () => {
  it("does not touch blocks whose Markdown did not change", () => {
    const markdown = pageToMarkdown(base);
    expect(applyMarkdown({ base, markdown })).toMatchObject({
      ok: true,
      page: base,
      changes: [],
    });
  });

  it("does not touch those next to a changed one", () => {
    const markdown = `Anfang\n\n${pageToMarkdown(base)}`
      .replace("\nändern", "\ngeändert")
      .replace("auch ändern", "auch geändert");
    const result = applyMarkdown({ base, markdown });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    expect(result.changes).toMatchObject([
      { change: "added" },
      { change: "changed", id: "five00000000" },
      { change: "changed", id: "seven0000000" },
    ]);
    const restored = JSON.stringify(result.page.content!.slice(1)).replaceAll(
      "geändert",
      "ändern",
    );
    expect(JSON.parse(restored)).toEqual(base.content);
  });
});
