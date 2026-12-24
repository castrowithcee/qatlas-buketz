/** Work on texts in code points, so that no sign is ever cut in half. */

export const signsOf = (text: string) => Array.from(text);

export function countSigns(text: string): number {
  let count = 0;
  for (const sign of text) count += sign ? 1 : 0;
  return count;
}

/** Where the code point at this position, from 0, starts. The end of the text when there is none. */
export function offsetOfSign(text: string, position: number): number {
  let offset = 0;
  for (let count = 0; count < position && offset < text.length; count++) {
    offset += text.codePointAt(offset)! > 0xffff ? 2 : 1;
  }
  return offset;
}

/** Lower case that keeps every code point at its position. */
export const lowerInPlace = (text: string) =>
  text
    // The one that depends on what is next to it, and the one that becomes two.
    .replaceAll("Σ", "σ")
    .split("İ")
    .map((part) => part.toLowerCase())
    .join("İ");

/**
 * Where the search stands in the text, without overlaps. Knuth, Morris and Pratt, because the time
 * of indexOf can grow with both lengths multiplied.
 */
export function occurrences(
  text: string,
  search: string,
  from = 0,
  most = Infinity,
): number[] {
  const found: number[] = [];
  if (search === "") return found;
  const back = new Int32Array(search.length);
  for (let at = 1, matched = 0; at < search.length; at++) {
    while (matched > 0 && search[at] !== search[matched]) {
      matched = back[matched - 1]!;
    }
    if (search[at] === search[matched]) matched++;
    back[at] = matched;
  }
  for (
    let at = from, matched = 0;
    at < text.length && found.length < most;
    at++
  ) {
    while (matched > 0 && text[at] !== search[matched]) {
      matched = back[matched - 1]!;
    }
    if (text[at] === search[matched]) matched++;
    if (matched === search.length) {
      found.push(at - matched + 1);
      matched = 0;
    }
  }
  return found;
}
