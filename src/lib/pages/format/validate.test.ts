import { describe, expect, it } from "vitest";
import { examplePage } from "./example-page";
import {
  isMarkdownTooLarge,
  MAX_BLOCKS,
  MAX_DEPTH,
  MAX_MARKDOWN_BYTES,
} from "./limits";
import { MARKS, NODES } from "./schema";
import { checkPage } from "./validate";
import { FORMAT_VERSION } from "./types";

let count = 0;
const id = () => `test${String(++count).padStart(8, "0")}`;
const node = (type: string, content?: unknown[], attrs: object = {}) => ({
  type,
  attrs: { id: id(), ...attrs },
  ...(content ? { content } : {}),
});
const paragraph = (...content: unknown[]) => node("paragraph", content);
const doc = (...content: unknown[]) => ({
  formatVersion: FORMAT_VERSION,
  type: "doc",
  content,
});
const codes = (input: unknown, schema?: "text") => {
  const result = checkPage(input, schema);
  return result.ok ? [] : result.issues.map((issue) => issue.code);
};
const quotes = (levels: number) => {
  let block: unknown = paragraph();
  for (let i = 1; i < levels; i++) block = node("blockquote", [block]);
  return block;
};

describe("page check", () => {
  it("accepts the example page, which has every type", () => {
    const page = examplePage();
    expect(checkPage(page)).toEqual({ ok: true, page });
    const json = JSON.stringify(page);
    for (const type of [...NODES.keys(), ...MARKS.keys()]) {
      expect(json).toContain(`"type":"${type}"`);
    }
  });

  it("names code, path and block", () => {
    const block = paragraph({ type: "text", text: "a\nb" });
    expect(checkPage(doc(block))).toEqual({
      ok: false,
      issues: [
        {
          code: "invalid_text",
          path: ["content", 0, "content", 0, "text"],
          blockId: block.attrs.id,
        },
      ],
    });
  });

  it("rejects wrong structure and attributes", () => {
    const text = { type: "text", text: "x" };
    const cell = { type: "tableCell" };
    const cases: [unknown, string][] = [
      [null, "invalid_page"],
      [[], "invalid_page"],
      [{ type: "doc", content: {} }, "invalid_page"],
      [{ type: "doc" }, "invalid_format_version"],
      [doc(null), "invalid_node"],
      [doc({ type: 1 }), "invalid_node"],
      [doc(text), "child_not_allowed"],
      [doc(node("listItem", [paragraph()])), "child_not_allowed"],
      [doc(paragraph(paragraph())), "child_not_allowed"],
      [
        doc(node("bulletList", [node("listItem", [quotes(2)])])),
        "child_not_allowed",
      ],
      [doc(node("horizontalRule", [paragraph()])), "child_not_allowed"],
      [doc(node("blockquote")), "children_missing"],
      [
        doc(node("columns", [node("column", [paragraph()])])),
        "children_missing",
      ],
      [
        doc(
          node("table", [
            node("tableRow", [cell, cell]),
            node("tableRow", [cell]),
          ]),
        ),
        "table_not_rectangular",
      ],
      [doc(node("heading")), "missing_attribute"],
      [doc(node("heading", [], { level: 7 })), "invalid_attribute"],
      [doc(node("paragraph", [], { color: "#fff" })), "invalid_attribute"],
      [doc(node("paragraph", [], { align: "left" })), "invalid_attribute"],
      [doc(node("paragraph", [], { style: "x" })), "unknown_attribute"],
      [doc(node("paragraph", [], { constructor: 1 })), "unknown_attribute"],
      [doc({ ...paragraph(), onclick: "x" }), "unknown_property"],
      [
        doc(node("bookmark", undefined, { href: "/a", target: "b" })),
        "invalid_attribute",
      ],
      [
        doc(
          paragraph({
            type: "weblink",
            attrs: { href: "javascript:alert(1)" },
          }),
        ),
        "invalid_attribute",
      ],
      [
        doc(
          paragraph({
            ...text,
            marks: [{ type: "link", attrs: { href: "//evil.org" } }],
          }),
        ),
        "invalid_attribute",
      ],
      [
        doc(paragraph({ ...text, marks: [{ type: "color" }] })),
        "missing_attribute",
      ],
      [
        doc(
          paragraph({ ...text, marks: [{ type: "bold" }, { type: "bold" }] }),
        ),
        "duplicate_mark",
      ],
      [
        doc(node("codeBlock", [{ ...text, marks: [{ type: "bold" }] }])),
        "invalid_mark",
      ],
      [doc(paragraph({ type: "text", text: "" })), "invalid_text"],
      [doc(node("poll", [], { note: "a\0" })), "not_storable"],
      [doc({ type: "paragraph" }), "id_missing"],
      [doc(node("paragraph", [], { id: "x" })), "id_invalid"],
      [
        doc(
          node("paragraph", [], { id: "aaaaaaaaaaaa" }),
          node("poll", [], { id: "aaaaaaaaaaaa" }),
        ),
        "id_duplicate",
      ],
    ];
    for (const [input, code] of cases) {
      expect(codes(input), JSON.stringify(input)).toContain(code);
    }
  });

  it("keeps unknown types and, in a newer format, unknown attributes", () => {
    const page = doc(
      node("poll", ["anything", { type: "x", weird: true }]),
      paragraph(
        { type: "text", text: "x", marks: [{ type: "glow", attrs: { a: 1 } }] },
        { type: "sparkline", content: [{ type: "text", text: "a\nb" }] },
      ),
      node("bulletList", [node("poll")]),
    );
    const copy = structuredClone(page);
    expect(codes(page)).toEqual([]);
    expect(page).toEqual(copy);
    const newer = {
      ...doc(node("paragraph", [], { indent: 2 })),
      formatVersion: FORMAT_VERSION + 1,
    };
    expect(codes(newer)).toEqual([]);
  });

  it("applies the smaller schema", () => {
    const callout = node("callout", [paragraph()], { kind: "note" });
    expect(codes(doc(callout), "text")).toEqual(["child_not_allowed"]);
    expect(codes(doc(paragraph(), node("poll")), "text")).toEqual([]);
  });

  it("limits blocks and levels", () => {
    const many = (length: number) =>
      doc(...Array.from({ length }, () => paragraph()));
    expect(codes(many(MAX_BLOCKS))).toEqual([]);
    expect(checkPage(many(MAX_BLOCKS + 1))).toMatchObject({
      issues: [{ code: "too_many_blocks", limit: MAX_BLOCKS }],
    });
    expect(codes(doc(quotes(MAX_DEPTH)))).toEqual([]);
    let list: unknown = paragraph();
    for (let i = 1; i < MAX_DEPTH; i++) {
      list = node("bulletList", [
        node("listItem", i === 1 ? [list] : [paragraph(), list]),
      ]);
    }
    expect(codes(doc(list))).toEqual([]);
    expect(codes(doc(node("blockquote", [list])))).toEqual(["too_deep"]);
    expect(checkPage(doc(quotes(MAX_DEPTH + 1)))).toMatchObject({
      issues: [{ code: "too_deep", limit: MAX_DEPTH }],
    });
  });

  it("measures Markdown in bytes", () => {
    expect(isMarkdownTooLarge("x".repeat(MAX_MARKDOWN_BYTES))).toBe(false);
    expect(isMarkdownTooLarge("x".repeat(MAX_MARKDOWN_BYTES + 1))).toBe(true);
    expect(isMarkdownTooLarge("ä".repeat(MAX_MARKDOWN_BYTES / 2 + 1))).toBe(
      true,
    );
  });

  it("survives hostile input", () => {
    let blocks: unknown = { type: "poll" };
    let data: unknown = [];
    for (let i = 0; i < 100_000; i++) {
      blocks = { type: "poll", content: [blocks] };
      data = [data];
    }
    expect(codes(doc(blocks))).toEqual(["too_deep"]);
    expect(codes(doc(node("poll", [], { data })))).toEqual(["data_too_deep"]);
    expect(
      codes(doc(paragraph({ type: "sparkline", content: [blocks] }))),
    ).toEqual(["too_deep"]);
    expect(codes(doc(...Array(100_000).fill(null)))).toHaveLength(100);
    expect(
      codes(
        JSON.parse(
          '{"formatVersion":1,"type":"doc","__proto__":{},"content":[{"type":"__proto__"},{"type":"paragraph","attrs":{"id":"aaaaaaaaaaaa","__proto__":1}}]}',
        ),
      ),
    ).toEqual(["unknown_property", "unknown_attribute"]);
  });
});
