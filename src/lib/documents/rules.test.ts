import { describe, expect, it } from "vitest";
import {
  CONTENT_MAX_BYTES,
  DOCUMENT_TITLE_MAX_LENGTH,
  checkContent,
  normalizeDocumentTitle,
  toMarkdown,
} from "./rules";

describe("document rules", () => {
  it("keeps a title in one line and within its length", () => {
    expect(normalizeDocumentTitle(" Ein\n Titel ")).toBe("Ein Titel");
    const longest = "x".repeat(DOCUMENT_TITLE_MAX_LENGTH);
    expect(normalizeDocumentTitle(longest)).toBe(longest);
    for (const bad of [" ", `${longest}x`, "a\0b", "a\u0007b", "\ud800"]) {
      expect(normalizeDocumentTitle(bad)).toBeNull();
    }
  });

  it("measures the content in bytes", () => {
    expect(checkContent("")).toBe("ok");
    expect(checkContent("x".repeat(CONTENT_MAX_BYTES))).toBe("ok");
    expect(checkContent("x".repeat(CONTENT_MAX_BYTES + 1))).toBe("too_large");
    expect(checkContent("ä".repeat(CONTENT_MAX_BYTES / 2 + 1))).toBe(
      "too_large",
    );
    expect(checkContent("a\0b")).toBe("not_storable");
  });

  it("puts the title above the content", () => {
    expect(toMarkdown({ title: "T", content: "Text\n" })).toBe("# T\n\nText\n");
  });
});
