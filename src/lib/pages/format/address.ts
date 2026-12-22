declare module "micromark-util-types" {
  interface TokenTypeMap {
    literalAutolink: "literalAutolink";
    literalAutolinkEmail: "literalAutolinkEmail";
    literalAutolinkHttp: "literalAutolinkHttp";
    literalAutolinkWww: "literalAutolinkWww";
  }
}

export interface BareAddress {
  type: "literalAutolinkEmail" | "literalAutolinkHttp" | "literalAutolinkWww";
  length: number;
}

/** The address without any markup that starts at a place of the text, as in GFM. */
export function addressAt(
  source: string,
  offset: number,
  before: string,
): BareAddress | null {
  if (/[hw]/i.test(source.charAt(offset))) {
    const url = urlAt(source, offset, before);
    if (url) return url;
  }
  if (/[\w.+/-]/.test(before)) return null;
  const email = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/y;
  email.lastIndex = offset;
  const found = email.exec(source)?.[0];
  return found && /[a-z]$/i.test(found)
    ? { type: "literalAutolinkEmail", length: found.length }
    : null;
}

function urlAt(
  source: string,
  offset: number,
  before: string,
): BareAddress | null {
  const isWww = /w/i.test(source.charAt(offset));
  if (!(isWww ? /[\s(*_[\]~]/ : /[^a-z]/i).test(before)) return null;
  const start = /https?:\/\/(?=[^\s\p{P}\p{S}])|www\.(?=\S)/iuy;
  start.lastIndex = offset;
  if (!start.test(source)) return null;
  const first = start.lastIndex;
  let end = first;
  let brackets = 0;
  let parentheses = 0;
  for (; end < source.length; end++) {
    const char = source.charAt(end);
    if (/[\s<\\|]/.test(char)) break;
    if (char === "[") brackets++;
    // The bracket around the address, such as the end of a label.
    if (char === "]" && --brackets < 0) break;
    if (char === "(") parentheses++;
    if (char === ")") parentheses--;
  }
  // Punctuation at the end belongs to the sentence.
  for (; end > first; end--) {
    const last = source.charAt(end - 1);
    if (last === ")") {
      if (parentheses++ >= 0) break;
    } else if (last === ";") {
      let name = end - 1;
      while (name > first && /[a-z\d]/i.test(source.charAt(name - 1))) name--;
      if (source.charAt(name - 1) === "&") end = name;
    } else if (!/[?!.,:*_~'"]/.test(last)) {
      break;
    }
  }
  const type = isWww ? "literalAutolinkWww" : "literalAutolinkHttp";
  return end > first ? { type, length: end - offset } : null;
}
