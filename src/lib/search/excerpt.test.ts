import { describe, expect, it } from "vitest";
import { findMatches, makeExcerpt, matchPatterns } from "./excerpt";
import { parseSearch } from "./language";

const matched = (query: string, words: string[], text: string) =>
  findMatches(text, matchPatterns(parseSearch(query), words)?.js ?? null).map(
    ([start, end]) => text.slice(start, end),
  );

describe("matchPatterns", () => {
  it("finds the forms, sequences and parts of words", () => {
    const text =
      "Aufgaben, Aufgabe und Hausaufgabe: Offene  Rechnung. Rechnung";
    expect(matched("aufgabe", ["aufgaben", "aufgabe"], text)).toEqual([
      "Aufgaben",
      "Aufgabe",
    ]);
    expect(matched('"offene rechnung"', [], text)).toEqual([
      "Offene  Rechnung",
    ]);
    expect(matched("contains:gab", [], text)).toEqual(["gab", "gab", "gab"]);
  });

  it("does not mark what is excluded", () => {
    expect(matchPatterns(parseSearch('!"a b" !contains:c'), [])).toBeNull();
  });

  it("builds its patterns from letters and digits only", () => {
    const { sql } = matchPatterns(
      parseSearch(`"a.* b')" contains:c$[x contains:(((`),
      ["d", "e|f", "(g"],
    )!;
    expect(sql.replaceAll(/\(\?<?[!:]|\[?\[:alnum:\]\]?|\[\^/g, "")).toMatch(
      /^[\p{L}\p{Nd}|)+\]]*$/u,
    );
  });
});

describe("makeExcerpt", () => {
  const js = /(?<![\p{L}\p{Nd}])(?:wort)(?![\p{L}\p{Nd}])/giu;
  it("counts the positions in the text it returns", () => {
    const excerpt = makeExcerpt(
      "schnitten ein\n\n  <b>Wort</b> und noch ein Wort abge",
      { start: true, end: true },
      js,
    )!;
    expect(excerpt.text).toBe("…ein <b>Wort</b> und noch ein Wort…");
    expect(excerpt.matches.map(([a, b]) => excerpt.text.slice(a, b))).toEqual([
      "Wort",
      "Wort",
    ]);
  });
  it("is null without a text", () => {
    expect(makeExcerpt(" \n", { start: false, end: false }, js)).toBeNull();
  });
});
