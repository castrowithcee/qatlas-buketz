import { describe, expect, it } from "vitest";
import {
  CONTENT_MAX_BYTES,
  PAGE_TITLE_MAX_LENGTH,
  UNTITLED_PAGE,
  checkContent,
  normalizePageTitle,
  titleFromName,
} from "./rules";

describe("page rules", () => {
  it("keeps a title in one line and within its length", () => {
    expect(normalizePageTitle(" Ein\n Titel ")).toBe("Ein Titel");
    const longest = "x".repeat(PAGE_TITLE_MAX_LENGTH);
    expect(normalizePageTitle(longest)).toBe(longest);
    for (const bad of [" ", `${longest}x`, "a\0b", "a\u0007b", "\ud800"]) {
      expect(normalizePageTitle(bad)).toBeNull();
    }
  });

  it("takes the title of a page without one like every other", () => {
    expect(normalizePageTitle(UNTITLED_PAGE)).toBe(UNTITLED_PAGE);
    expect(titleFromName(`${UNTITLED_PAGE}.md`)).toBe(UNTITLED_PAGE);
    expect(titleFromName("  .md")).toBe(".md");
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
});
