import { describe, expect, it } from "vitest";
import { isAllowedUrl } from "./url";

describe("page addresses", () => {
  it("allows web, mail, phone and paths of the instance", () => {
    for (const url of [
      "http://example.org",
      "HTTPS://example.org/a%20b?c=d#e",
      "mailto:a@example.org",
      "tel:+49123",
      "/",
      "/w/a/../b",
    ]) {
      expect(isAllowedUrl(url), url).toBe(true);
    }
  });

  it("rejects everything else", () => {
    for (const url of [
      "",
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
      " https://example.org",
      "\u0001https://example.org",
      "java\tscript:alert(1)",
      "/\t/evil.org",
      "//evil.org",
      "/\\evil.org",
      "\\\\evil.org",
      "\\/evil.org",
      "https:\\\\evil.org",
      "https:evil.org",
      "https:///evil.org",
      "https://",
      "mailto:",
      "relative/path",
      "#anchor",
      "http://[",
      null,
      7,
    ]) {
      expect(isAllowedUrl(url), String(url)).toBe(false);
    }
  });
});
