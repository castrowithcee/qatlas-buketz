import { describe, expect, it } from "vitest";
import { markdownToPage } from "./read";

const LENGTH = 4_000;

/** Fills a length with the text again and again. */
const repeat =
  (text: string, before = "", after = "") =>
  (length: number) =>
    before + text.repeat(Math.ceil(length / text.length)) + after;
/** Half of the length with one text, half with the other. */
const halves = (first: string, second: string) => (length: number) =>
  repeat(first)(length / 2) + repeat(second)(length / 2);
const numbered = (line: (index: number) => string) => (length: number) => {
  let text = "";
  for (let index = 0; text.length < length; index++) text += line(index);
  return text;
};

/** Texts for which the parser alone takes a time that grows faster than their length, and close relatives. */
const TEXTS: Record<string, (length: number) => string> = {
  "opening brackets": repeat("["),
  "closing brackets": repeat("]"),
  "nested links": halves("[", "](a)"),
  "unfinished links": repeat('[a](<b "'),
  "asterisks between letters": repeat("a*"),
  "asterisks and underscores": repeat("*a_ "),
  "nested emphasis": halves("*a **b ", "b** a* "),
  tildes: repeat("~~a "),
  "backticks of growing length": numbered(
    (index) => `${"`".repeat(index + 1)}a`,
  ),
  "open comments": repeat("a <!-- "),
  "open tags": repeat("<a b='"),
  colons: repeat(":a"),
  "directive labels": repeat(":a["),
  "nested directive labels": halves(":a[", "]"),
  "directive attributes": repeat(".b ", ":a{", "}"),
  "unclosed containers": repeat(":::a\n"),
  "containers in quotes": repeat("> :::a\n"),
  "nested containers": (length) => {
    const depth = Math.ceil(Math.sqrt(2 * length));
    return numbered((index) => `${":".repeat(Math.max(3, depth - index))}a\n`)(
      length,
    );
  },
  "deep quotes": repeat("> "),
  "deep lists": repeat("- "),
  "deep numbered lists": repeat("1. "),
  "lists nested line by line": numbered(
    (index) => `${"  ".repeat(index)}- a\n`,
  ),
  "long lists": repeat("- a\n"),
  "lines after a quote": repeat("a\n", "> a\n"),
  "lines after many quotes": repeat("> a\nb\n\n"),
  "underlined headings": repeat("a\n=\n"),
  "pipes in lines": repeat("a|b\n"),
  "a short header above long rows": repeat("|a|b|\n", "|a|\n|-|\n"),
  "a wide table": (length) =>
    `${repeat("|a")(length / 2)}\n${repeat("|-")(length / 2)}\n`,
  "link definitions": numbered((index) => `[${index}]: a\n`),
  "one definition used often": repeat(
    "[a]\n\n",
    `[a]: /${"b".repeat(5_000)}\n\n`,
  ),
  footnotes: repeat("[^a] ", "[^a]: b\n\n"),
  "addresses with underscores": repeat("www.a_"),
  "addresses with references": repeat("&a;", "http://a.b/"),
  "addresses with brackets": repeat("https://a](b "),
  "mail addresses": repeat("a@example."),
  escapes: repeat("\\*"),
  "exclamation marks between escapes": repeat("a!b\\* "),
  "ampersands between lines": repeat("a&b\n"),
  "short lines": repeat("a\n"),
  "paragraphs behind quotes": repeat("> a\n\nb\n\n"),
  "paragraphs behind lists": repeat("- a\n\nb\n\n"),
  spaces: repeat(" ", "a", "b"),
  NUL: repeat("\0"),
};

describe("hostile Markdown", () => {
  it.each(Object.entries(TEXTS))(
    "takes twice the time for twice the length at most: %s",
    (_, text) => {
      const measure = (length: number) => {
        const markdown = text(length);
        const start = process.cpuUsage();
        // It is read or refused, but never throws.
        const result = markdownToPage(markdown);
        const { user } = process.cpuUsage(start);
        expect(result).toHaveProperty("ok");
        return user / 1_000;
      };
      measure(LENGTH / 10);
      const once = measure(LENGTH);
      // Generous, because garbage collection and a busy machine count as well.
      expect(measure(2 * LENGTH)).toBeLessThan(3 * once + 400);
    },
    30_000,
  );
});
