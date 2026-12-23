import { describe, expect, it } from "vitest";
import { normalizeLinkUrl } from "./url";

describe("normalizeLinkUrl", () => {
  it("drops the fragment and the default port", () => {
    expect(normalizeLinkUrl("HTTPS://Example.org:443/a?b=1#c")).toBe(
      "https://example.org/a?b=1",
    );
  });

  it.each([
    "ftp://example.org/",
    "javascript:alert(1)",
    "https://user@example.org/",
    "https://:secret@example.org/",
    "https://example.org:8443/",
    "example.org",
    `https://example.org/${"a".repeat(2048)}`,
  ])("refuses %s", (input) => {
    expect(normalizeLinkUrl(input)).toBeNull();
  });
});
