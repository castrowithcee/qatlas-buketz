import type { ParsedSearch } from "./language";

/**
 * Where a text holds what was searched for. The texts are those of others, so nothing here marks
 * them: every match is a pair of positions, start and end (exclusive), counted like the indexes of a
 * JavaScript string.
 */
export type TextMatch = [start: number, end: number];

export const EXCERPT_LENGTH = 240;
/** How much of an excerpt lies before the first match. */
export const EXCERPT_LEAD = 60;

const wordsOf = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{Nd}]+/gu) ?? [];

/**
 * The regular expression for the matches, one for the database to find the first and one for here to
 * find all. Null if there is nothing to look for. Both consist of letters, digits and fixed parts
 * only. words are the forms in which the texts hold the words searched for.
 */
export function matchPatterns(
  { groups }: ParsedSearch,
  words: string[],
): { sql: string; js: RegExp } | null {
  const terms = groups.flat().filter(({ not }) => !not);
  const sequences = (type: "phrase" | "contains") =>
    terms
      .filter((term) => term.type === type)
      .map(({ text }) => wordsOf(text))
      .filter((tokens) => tokens.length > 0);
  const whole = [
    ...sequences("phrase").filter((tokens) => tokens.length > 1),
    ...words.flatMap((word) => {
      const tokens = wordsOf(word);
      return tokens.length === 1 ? [tokens] : [];
    }),
  ];
  const parts = sequences("contains");
  if (whole.length + parts.length === 0) return null;
  const build = (between: string, before: string, after: string) =>
    [
      ...(whole.length > 0
        ? [
            `${before}(?:${whole.map((tokens) => tokens.join(between)).join("|")})${after}`,
          ]
        : []),
      ...parts.map((tokens) => tokens.join(between)),
    ].join("|");
  return {
    sql: build("[^[:alnum:]]+", "(?<![[:alnum:]])", "(?![[:alnum:]])"),
    js: new RegExp(
      build("[^\\p{L}\\p{Nd}]+", "(?<![\\p{L}\\p{Nd}])", "(?![\\p{L}\\p{Nd}])"),
      "giu",
    ),
  };
}

export function findMatches(text: string, pattern: RegExp | null): TextMatch[] {
  return pattern
    ? Array.from(text.matchAll(pattern), (match) => [
        match.index,
        match.index + match[0].length,
      ])
    : [];
}

export type Excerpt = { text: string; matches: TextMatch[] };

/** One line of a text that may be cut at either end. Null if there is no text. */
export function makeExcerpt(
  part: string,
  cut: { start: boolean; end: boolean },
  pattern: RegExp | null,
): Excerpt | null {
  let text = part.replace(/\s+/g, " ").trim();
  if (text === "") return null;
  // A word cut in two goes, unless it is far too long to be one.
  if (cut.start) text = `…${text.replace(/^\S{0,40} /, "")}`;
  if (cut.end) text = `${text.replace(/ \S{0,40}$/, "")}…`;
  return { text, matches: findMatches(text, pattern) };
}
