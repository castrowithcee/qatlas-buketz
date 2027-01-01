/**
 * The writer keeps whitespace at the end of a paragraph as a character reference, so that reading gives the same
 * text. To whoever only reads it says nothing.
 */

const FENCE = /^[\s>]*(`{3,}|~{3,})/;
/** What begins a block of its own, so that the line before it ends one. */
const BLOCK = /^[\s>]*(?:$|:{3,}|::|#{1,6}\s|[-*+]\s|\d{1,9}[.)]\s|`{3}|~{3})/;
/** A marker with or without a box, or the box alone. */
const MARKERS = /^(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})(?:\s*\[[ x]\])?|\[[ x]\])?$/;
const TOKENS = ["&#x20;", "&#x9;", ":br[]"];

// Loops instead of patterns such as /[ \t]+$/, which take quadratic time on a long run that does not end the text.
export function trimBlanks(text: string, end = text.length): string {
  while (end > 0 && (text[end - 1] === " " || text[end - 1] === "\t")) end--;
  return text.slice(0, end);
}

/** The text without the references and empty breaks at its end, or as it is if it ends with none. */
function trimRefs(text: string): string {
  let rest = trimBlanks(text);
  let found = false;
  for (;;) {
    const token = TOKENS.find((it) => rest.endsWith(it));
    // An escaped one is text that somebody wrote.
    if (!token || rest.at(-token.length - 1) === "\\") break;
    rest = trimBlanks(rest, rest.length - token.length);
    found = true;
  }
  return found ? rest : text;
}

/** A line of markers alone would not be the same block any more. */
function isOnlyMarkers(line: string): boolean {
  let start = 0;
  while (start < line.length && /[\s>]/.test(line[start]!)) start++;
  return MARKERS.test(line.slice(start).trimEnd());
}
export function trimEnds(markdown: string): string {
  const lines = markdown.split("\n");
  let fence: string | undefined;
  return lines
    .map((line, index) => {
      const mark = FENCE.exec(line)?.[1];
      if (fence) {
        if (mark?.startsWith(fence) && line.trimEnd().endsWith(mark)) {
          fence = undefined;
        }
        return line;
      }
      if (mark) {
        fence = mark;
        return line;
      }
      // shortcut: indented code after a blank line is left alone, so is a deeply nested paragraph there.
      if (/^(?: {4}|\t)/.test(line) && lines[index - 1] === "") return line;
      if (/^[\s>]*\|/.test(line)) {
        const cells = line.split(" |");
        const last = cells.pop()!;
        return [...cells.map(trimRefs), last].join(" |");
      }
      const next = lines[index + 1];
      const isHeading = /^[\s>]*#{1,6}\s/.test(line);
      if (!isHeading && next !== undefined && !BLOCK.test(next)) return line;
      const trimmed = trimRefs(line);
      return !isHeading && isOnlyMarkers(trimmed) ? line : trimmed;
    })
    .join("\n");
}
