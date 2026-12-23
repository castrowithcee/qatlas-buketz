/**
 * The search language. Without database access, so client components can use it too.
 *
 *   a b            all of them
 *   a | b          one of them, binds tighter than the space
 *   !a             not this one
 *   "a b"          exactly this sequence of words
 *   =a             exactly this word, without other forms and synonyms
 *   contains:a     a part of a word
 *
 * The result is data. Only the database turns it into a query, and never from its text. No input is
 * an error: what makes no sense is read as words, and a note says so.
 */

export const SEARCH_MAX_LENGTH = 500;
export const SEARCH_MAX_TERMS = 32;

export type SearchTerm = {
  type: "word" | "exact" | "phrase" | "contains";
  /** Holds at least one letter or digit. */
  text: string;
  not: boolean;
};

export const SEARCH_NOTES = [
  /** A quotation mark without its counterpart, what follows it is read as words. */
  "unclosed_quote",
  /** An operator without a term is left out. */
  "stray_operator",
  /** Nothing in the input can be searched for, so nothing is found. */
  "no_terms",
  /** Everything behind the first SEARCH_MAX_LENGTH characters or SEARCH_MAX_TERMS terms is left out. */
  "too_long",
] as const;
export type SearchNote = (typeof SEARCH_NOTES)[number];

export type ParsedSearch = {
  /** Every group has to match, a group matches with any of its terms. */
  groups: SearchTerm[][];
  notes: SearchNote[];
};

const SEARCHABLE = /[\p{L}\p{Nd}]/u;
// The typographic marks are what phones and word processors type.
const QUOTES = '"“”„‟«»';
const QUOTED = new RegExp(`[${QUOTES}]([^${QUOTES}]*)[${QUOTES}]`, "uy");
const PLAIN = new RegExp(`[^\\s|${QUOTES}]+`, "uy");

export function parseSearch(input: string): ParsedSearch {
  const notes = new Set<SearchNote>();
  const text = input.toWellFormed().replaceAll("\0", " ");
  if (text.trim() === "") return { groups: [], notes: [] };
  if (text.length > SEARCH_MAX_LENGTH) notes.add("too_long");
  const source = text.slice(0, SEARCH_MAX_LENGTH).toWellFormed();

  const groups: SearchTerm[][] = [];
  let count = 0;
  let either = false; // A | waits for its right side.
  let at = 0;
  const match = (pattern: RegExp) => {
    pattern.lastIndex = at;
    const found = pattern.exec(source);
    if (found) at = pattern.lastIndex;
    return found;
  };

  while (at < source.length) {
    if (match(/\s+/uy)) continue;
    if (match(/\|/uy)) {
      if (either || groups.length === 0) notes.add("stray_operator");
      either = groups.length > 0;
      continue;
    }
    const not = match(/!/uy) !== null;
    const mark = match(/=|contains:/iuy)?.[0].toLowerCase();
    let type: SearchTerm["type"] =
      mark === "=" ? "exact" : mark ? "contains" : "word";
    const quoted = match(QUOTED);
    if (quoted && type !== "contains") type = "phrase";
    let term = quoted?.[1] ?? match(PLAIN)?.[0];
    if (term === undefined && match(new RegExp(`[${QUOTES}]`, "uy"))) {
      notes.add("unclosed_quote");
      term = match(PLAIN)?.[0];
    }
    if (term === undefined || !SEARCHABLE.test(term)) {
      notes.add("stray_operator");
      continue;
    }
    if (count === SEARCH_MAX_TERMS) {
      notes.add("too_long");
      break;
    }
    count += 1;
    const entry = { type, text: term, not };
    if (either) groups.at(-1)!.push(entry);
    else groups.push([entry]);
    either = false;
  }
  if (either) notes.add("stray_operator");
  if (groups.length === 0) notes.add("no_terms");
  return { groups, notes: [...notes] };
}
