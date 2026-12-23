import { describe, expect, it } from "vitest";
import { checkDetails, normalizeLinks, PROJECT_LINKS_MAX } from "./details";

const link = (url: string, label = "Repo") => ({ label, url });

describe("links of a project", () => {
  it("takes web addresses only and trims", () => {
    expect(
      normalizeLinks([link(" https://example.com/a?b=1 ", " A  b ")]),
    ).toEqual([link("https://example.com/a?b=1", "A b")]);
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,x",
      "ftp://example.com",
      "//example.com",
      "https:example.com",
      "https://exa mple.com",
      "https://",
    ]) {
      expect(normalizeLinks([link(url)]), url).toBeNull();
    }
  });

  it("limits label and number", () => {
    const url = "https://example.com";
    expect(normalizeLinks([link(url, " ")])).toBeNull();
    expect(normalizeLinks([link(url, "a".repeat(101))])).toBeNull();
    expect(
      normalizeLinks(Array(PROJECT_LINKS_MAX + 1).fill(link(url))),
    ).toBeNull();
  });
});

describe("dates of a project", () => {
  it("are calendar dates", () => {
    expect(checkDetails({ startDate: "2027-02-28" })).toHaveProperty("change");
    expect(checkDetails({ targetDate: "2027-02-30" })).toEqual({
      invalid: "targetDate",
    });
  });
});
