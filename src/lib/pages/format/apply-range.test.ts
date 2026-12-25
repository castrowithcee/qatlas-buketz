import { describe, expect, it } from "vitest";
import { applyMarkdown, type PageRange } from "./apply";
import { examplePage } from "./example-page";
import { FORMAT_VERSION, type Page, type UnknownNode } from "./types";
import { pageToMarkdown } from "./write";

const contentAt = (page: Page, path: PageRange["path"]) =>
  (
    path.reduce<object>((node, key) => node[key as never], page) as {
      content: UnknownNode[];
    }
  ).content;

function markdownOf(page: Page, { path, from, to }: PageRange): string {
  const content = contentAt(page, path).slice(from, to);
  return pageToMarkdown({ ...page, content });
}

describe("a range of the page", () => {
  const base = examplePage();
  const lists: PageRange = { path: [], from: 4, to: 7 };
  const inCallout: PageRange = { path: ["content", 11], from: 0, to: 1 };
  const inDetails: PageRange = {
    path: ["content", 12, "content", 1],
    from: 0,
    to: 1,
  };

  it.each([lists, inCallout, inDetails, { path: [], from: 2, to: 2 }])(
    "stays the same without a change: %o",
    (range) => {
      const markdown = markdownOf(base, range);
      const result = applyMarkdown({ base, markdown, range });
      expect(result).toMatchObject({ ok: true, page: base, changes: [] });
    },
  );

  it("changes nothing outside", () => {
    const markdown = markdownOf(base, lists).replace("drei", "vier fünf");
    const result = applyMarkdown({ base, markdown, range: lists });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.changes).toHaveLength(2);
    const { content } = result.page;
    expect(content).toHaveLength(base.content!.length);
    content!.forEach((block, index) => {
      if (index !== 5) expect(block).toBe(base.content![index]);
    });
  });

  it("changes something inside of another block", () => {
    const result = applyMarkdown({
      base,
      markdown: "Achtung!\n\nMehr dazu",
      range: inCallout,
    });
    if (!result.ok) throw new Error(result.error.code);
    expect(contentAt(result.page, inCallout.path)).toMatchObject([
      { attrs: { id: "block0000027" }, content: [{ text: "Achtung!" }] },
      { content: [{ text: "Mehr dazu" }] },
    ]);
    expect(result.page.content!.toSpliced(11, 1)).toEqual(
      base.content!.toSpliced(11, 1),
    );
  });

  it("inserts between two blocks", () => {
    const range = { path: [], from: 1, to: 1 };
    const result = applyMarkdown({ base, markdown: "neu", range });
    if (!result.ok) throw new Error(result.error.code);
    expect(result.changes).toMatchObject([{ change: "added" }]);
    expect(result.page.content!.toSpliced(1, 1)).toEqual(base.content);
  });

  it("copies what has the ID of a block outside, also before the original", () => {
    const markdown = [
      '::image[Bild]{#block0000037 file="file-2"}',
      "::unsupported[poll: Morgen]{#block0000042}",
      ':::callout{#block0000026 kind="tip"}\nAchtung\n:::',
    ].join("\n\n");
    const range = { path: [], from: 0, to: 0 };
    const result = applyMarkdown({ base, markdown, range });
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    const [image, poll, callout, ...rest] = result.page
      .content as UnknownNode[];
    expect(rest).toEqual(base.content);
    expect(image).toMatchObject({ type: "image", attrs: { file: "file-2" } });
    expect(poll).toMatchObject({
      type: "poll",
      attrs: { question: "Wann?" },
      content: [{ content: [{ text: "Morgen" }] }],
    });
    expect(callout).toMatchObject({ type: "callout", attrs: { kind: "tip" } });
    expect(result.changes).toHaveLength(4);
  });

  it("reports a loss only if the rest of the page does not have it", () => {
    const text = (id: string): UnknownNode => ({
      type: "paragraph",
      attrs: { id },
      content: [{ type: "mention", attrs: { account: "a1" } }],
    });
    const page = { ...base, content: [text("text00000001")] } as Page;
    const range = { path: [], from: 0, to: 1 };
    expect(applyMarkdown({ base: page, markdown: "a", range })).toMatchObject({
      error: { losses: [{ id: "text00000001", kind: "mention" }] },
    });
  });

  it("does not take a range that is not there", () => {
    for (const range of [
      { path: [], from: 0, to: 99 },
      { path: [], from: 2, to: 1 },
      { path: ["content", 99], from: 0, to: 0 },
      { path: ["constructor"], from: 0, to: 0 },
    ]) {
      expect(() => applyMarkdown({ base, markdown: "", range })).toThrow(
        RangeError,
      );
    }
  });
});

describe("refused input", () => {
  const base = examplePage();

  it("gives the limits of the reader and of the format", () => {
    expect(applyMarkdown({ base, markdown: "> ".repeat(12) + "a" })).toEqual({
      ok: false,
      error: { code: "too_deep", line: 1, limit: 10 },
    });
    // Each part is fine, but both together are too deep.
    const range = { path: ["content", 11], from: 1, to: 1 };
    const markdown = "> ".repeat(9) + "a";
    expect(applyMarkdown({ base, markdown, range })).toMatchObject({
      error: { code: "invalid_result", issues: [{ code: "too_deep" }] },
    });
    // The parent needs at least one block.
    expect(
      applyMarkdown({ base, markdown: "", range: { ...range, from: 0 } }),
    ).toMatchObject({
      error: { code: "invalid_result", issues: [{ code: "children_missing" }] },
    });
  });

  it("does not write to a page that is not valid or newer", () => {
    const newer = { ...base, formatVersion: FORMAT_VERSION + 1 };
    expect(applyMarkdown({ base: newer, markdown: "a" })).toEqual({
      ok: false,
      error: { code: "newer_format" },
    });
    const broken = { ...base, content: [{ type: "details" }] } as Page;
    expect(applyMarkdown({ base: broken, markdown: "a" })).toMatchObject({
      error: { code: "invalid_base" },
    });
  });
});
