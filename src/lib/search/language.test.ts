import { describe, expect, it } from "vitest";
import {
  parseSearch,
  SEARCH_MAX_LENGTH,
  SEARCH_MAX_TERMS,
  type SearchTerm,
} from "./language";

/** The groups in short: the sign of the type, ! for excluded, | between the terms of a group. */
const short = (input: string) =>
  parseSearch(input).groups.map((group) =>
    group
      .map(
        ({ type, text, not }: SearchTerm) =>
          `${not ? "!" : ""}${{ word: "", exact: "=", phrase: "~", contains: "*" }[type]}${text}`,
      )
      .join("|"),
  );
const notes = (input: string) => parseSearch(input).notes;

describe("the search language", () => {
  it.each([
    ["Rechnung Angebot", ["Rechnung", "Angebot"]],
    ["Rechnung | Angebot", ["Rechnung|Angebot"]],
    ["a|b c|d", ["a|b", "c|d"]],
    ["Rechnung !Angebot", ["Rechnung", "!Angebot"]],
    ['"offene Rechnung" Kunde', ["~offene Rechnung", "Kunde"]],
    ["=Rückgabe !Retoure", ["=Rückgabe", "!Retoure"]],
    ["!=Rückgabe", ["!=Rückgabe"]],
    ['!"offene Rechnung"', ["!~offene Rechnung"]],
    ['="offene Rechnung"', ["~offene Rechnung"]],
    ["contains:gabe", ["*gabe"]],
    ['CONTAINS:"gabe"', ["*gabe"]],
    ["!contains:gabe | =a", ["!*gabe|=a"]],
    ["„offene Rechnung“ »zwei Worte«", ["~offene Rechnung", "~zwei Worte"]],
    ["E-Mail a=b Achtung! größer", ["E-Mail", "a=b", "Achtung!", "größer"]],
    ["!Angebot", ["!Angebot"]],
  ])("reads %s", (input, groups) => {
    expect(short(input)).toEqual(groups);
    expect(notes(input)).toEqual([]);
  });

  it.each([
    ['"offene Rechnung', ["offene", "Rechnung"], "unclosed_quote"],
    ['Kunde "', ["Kunde"], "unclosed_quote"],
    ["| Rechnung", ["Rechnung"], "stray_operator"],
    ["Rechnung |", ["Rechnung"], "stray_operator"],
    ["a || b", ["a|b"], "stray_operator"],
    ["a ! b", ["a", "b"], "stray_operator"],
    ["a = b", ["a", "b"], "stray_operator"],
    ["contains: b", ["b"], "stray_operator"],
    ['a "" b', ["a", "b"], "stray_operator"],
    ["a & b", ["a", "b"], "stray_operator"],
  ])("reads %s as words and says so", (input, groups, note) => {
    expect(short(input)).toEqual(groups);
    expect(notes(input)).toContain(note);
  });

  it("tells nothing to search for from nothing that can be searched for", () => {
    expect(parseSearch("  \n ")).toEqual({ groups: [], notes: [] });
    for (const input of ["!!!", "|", '""', "= ! |", ":-)", "\0?"]) {
      expect(short(input)).toEqual([]);
      expect(notes(input)).toContain("no_terms");
    }
  });

  it("leaves out what is too long", () => {
    const many = parseSearch("a ".repeat(SEARCH_MAX_TERMS + 1));
    expect(many.groups).toHaveLength(SEARCH_MAX_TERMS);
    expect(many.notes).toEqual(["too_long"]);
    expect(parseSearch("a ".repeat(SEARCH_MAX_TERMS)).notes).toEqual([]);
    const long = parseSearch("x".repeat(SEARCH_MAX_LENGTH + 1));
    expect(long.groups[0]![0]!.text).toHaveLength(SEARCH_MAX_LENGTH);
    expect(long.notes).toEqual(["too_long"]);
    // An emoji cut in two.
    expect(
      parseSearch(
        `${"x".repeat(SEARCH_MAX_LENGTH - 1)}😀`,
      ).groups[0]![0]!.text.isWellFormed(),
    ).toBe(true);
  });

  it("ends on any mixture of its signs", () => {
    const signs = ['"', "|", "!", "=", "contains:", " ", "a", "«", "\\", "'"];
    for (let n = 0; n < 5000; n += 1) {
      const input = Array.from(
        { length: 6 },
        (_, k) => signs[Math.floor(n / 7 ** k) % signs.length],
      ).join("");
      for (const { text } of parseSearch(input).groups.flat()) {
        expect(text).toMatch(/[\p{L}\p{Nd}]/u);
      }
    }
  });
});
