import { describe, expect, it } from "vitest";
import { examplePage } from "./example-page";
import { assignBlockIds, createBlockId, isBlockId } from "./ids";
import type { UnknownNode } from "./types";
import { checkPage } from "./validate";

const paragraph = (id?: unknown) => ({
  type: "paragraph",
  ...(id === undefined ? {} : { attrs: { id } }),
});

describe("block IDs", () => {
  it("creates IDs of the agreed form", () => {
    const ids = Array.from({ length: 2000 }, createBlockId);
    expect(ids.every(isBlockId)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(ids.join("")).size).toBe(36);
    expect(isBlockId("1aaaaaaaaaaa")).toBe(false);
  });

  it("replaces missing, invalid and repeated IDs; the first place keeps one", () => {
    const page: {
      formatVersion: number;
      type: string;
      content: UnknownNode[];
    } = {
      formatVersion: 1,
      type: "doc",
      content: [
        { type: "poll", attrs: { id: "aaaaaaaaaaaa" } },
        paragraph("aaaaaaaaaaaa"),
        paragraph("x"),
        paragraph(),
        { type: "poll" },
        {
          type: "poll",
          content: [paragraph("aaaaaaaaaaaa"), { type: "x", attrs: { id: 1 } }],
        },
      ],
    };
    const copy = structuredClone(page);
    const result = assignBlockIds(page);
    expect(page).toEqual(copy);
    expect(result.content[0]).toEqual(page.content[0]);
    for (const node of result.content.slice(1, 4)) {
      expect(isBlockId(node!.attrs?.id)).toBe(true);
      expect(node!.attrs?.id).not.toBe("aaaaaaaaaaaa");
    }
    expect(result.content[4]).toEqual({ type: "poll" });
    const [nested, other] = result.content[5]!.content!;
    expect((nested as { attrs: { id: string } }).attrs.id).not.toBe(
      "aaaaaaaaaaaa",
    );
    expect(other).toEqual({ type: "x", attrs: { id: 1 } });
    expect(checkPage(result).ok).toBe(true);
  });

  it("keeps a good page and survives any input", () => {
    expect(assignBlockIds(examplePage())).toEqual(examplePage());
    expect(assignBlockIds(null)).toBeNull();
    let deep: unknown = paragraph();
    for (let i = 0; i < 100_000; i++) {
      deep = { type: "poll", content: [deep] };
    }
    expect(() =>
      assignBlockIds({ type: "doc", content: [deep] }),
    ).not.toThrow();
  });
});
