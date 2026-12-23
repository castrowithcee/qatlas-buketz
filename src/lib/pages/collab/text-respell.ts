/**
 * Carries a change of canonical Markdown over to how its author has spelled it: `*` for a list, other indentation,
 * lines broken by hand, tables without spaces. The result is a proposal, only reading it tells whether it is right.
 */

import { commonSequence } from "../format/match-sequence";
import { apply, diffTokens, numberAll, rebase } from "./text-diff";

export interface Spelling {
  /** Lines that only differ in the number of an item stay. Only the first number of a list means something. */
  keepNumbers: boolean;
  /** New lines begin as the lines around them do. */
  usePrefixes: boolean;
  /** Canonical Markdown begins a list behind another one with the other mark, here the first one has it. */
  swapMarks?: boolean;
}

/** Quotes, items and indentation in front of the text of a line. */
const PREFIX =
  /^(?:[ \t]*(?:>|[-*+](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)))*[ \t]*/;
const SWAP: Record<string, string> = { "-": "*", "*": "-", ".": ")", ")": "." };
const prefixOf = (line: string) => PREFIX.exec(line)![0];
const kindOf = (prefix: string) => prefix.replace(/\d+/g, "1");

/** What a line says in any spelling. */
function keyOf(line: string): string {
  const text = line.slice(prefixOf(line).length);
  const words = text.match(/[\p{L}\p{N}\p{M}\p{So}]+/gu);
  if (words) return `w${words.join("").toLowerCase()}`;
  return [...new Set(text.replace(/[\s\\]/g, ""))].toSorted().join("");
}

/** `written` is the author's spelling of `before`. Returns that of `after`. None of them ends with a line feed. */
export function respell(
  before: string,
  written: string,
  after: string,
  { keepNumbers, usePrefixes, swapMarks }: Spelling,
): string {
  const turn = (line: string) =>
    swapMarks
      ? line.replace(PREFIX, (it) => it.replace(/[-*.)]/g, (c) => SWAP[c]!))
      : line;
  const b = before.split("\n").map(turn);
  const w = written.split("\n");
  const a = after.split("\n").map(turn);
  const partners = new Map(match(b.map(keyOf), w.map(keyOf)));
  const plain = (line: string) =>
    keepNumbers ? line.replace(PREFIX, kindOf) : line;
  const [keysB, keysA] = numberAll(b.map(plain), a.map(plain));
  const spell = usePrefixes
    ? prefixSpeller(b, w, partners)
    : (line: string) => line;

  let result = "";
  let [fromB, fromW, fromA] = [0, 0, 0];
  // Lines that stayed and are known in both spellings divide the text into parts.
  const anchors = commonSequence(keysB!, keysA!).flatMap(([inB, inA]) => {
    const inW = partners.get(inB);
    return inW === undefined ? [] : [[inB, inW, inA] as const];
  });
  for (const [toB, toW, toA] of [
    ...anchors,
    [b.length, w.length, a.length] as const,
  ]) {
    const isSame =
      toB - fromB === toA - fromA &&
      keysB!.slice(fromB, toB).every((key, n) => key === keysA![fromA + n]);
    const join = (lines: string[]) => lines.map((line) => `${line}\n`).join("");
    const own = join(w.slice(fromW, toW));
    if (isSame) result += own;
    else {
      const at = fromB;
      const was = b.slice(fromB, toB).map((line, n) => spell(line, at + n));
      const is = a.slice(fromA, toA).map((line, n) => spell(line, at + n));
      // Without a blank line between, new blocks would become one with those around them.
      const merged =
        own === "" || swapMarks ? null : mergeWords(join(was), own, join(is));
      result += merged ?? join(is);
    }
    if (toW < w.length) result += `${w[toW]}\n`;
    [fromB, fromW, fromA] = [toB + 1, toW + 1, toA + 1];
  }
  return result.replace(/\n$/, "");
}

function match(a: string[], b: string[]): [number, number][] {
  const [keysA, keysB] = numberAll(a, b);
  return commonSequence(keysA!, keysB!);
}

/** `null` if the change concerns what the author has spelled in another way. */
function mergeWords(
  before: string,
  written: string,
  after: string,
): string | null {
  const split = (text: string): string[] =>
    text.match(/[\p{L}\p{N}\p{M}]+|\s+|[^\p{L}\p{N}\p{M}\s]/gu) ?? [];
  const [b, w, a] = [split(before), split(written), split(after)];
  // A line broken by hand is no difference.
  const loose = (tokens: string[]) =>
    tokens.map((token) => (/\s/.test(token) ? " " : token));
  const change = rebase(diffTokens(loose(b), loose(w)), diffTokens(b, a));
  return change && apply(w, change, a).join("");
}

/** Begins a canonical line as the author begins lines of that kind close to it. */
function prefixSpeller(
  before: string[],
  written: string[],
  partners: Map<number, number>,
) {
  type Places = Map<string, { at: number; prefix: string }[]>;
  const lines: Places = new Map();
  /** The indentation below an item follows from its mark. */
  const below: Places = new Map();
  const add = (places: Places, kind: string, at: number, prefix: string) => {
    const list = places.get(kind);
    if (list) list.push({ at, prefix });
    else places.set(kind, [{ at, prefix }]);
  };
  const blank = (prefix: string) => prefix.replace(/[^\s>]/g, " ");
  for (const [at, partner] of partners) {
    if (before[at]!.trim() === "") continue;
    const canonical = prefixOf(before[at]!);
    const prefix = prefixOf(written[partner]!);
    add(lines, kindOf(canonical), at, prefix);
    add(below, blank(canonical), at, blank(prefix));
  }
  return (line: string, at: number): string => {
    const canonical = prefixOf(line);
    if (line === canonical && line.trim() === "") return line;
    for (let length = canonical.length; length >= 0; length--) {
      const start = canonical.slice(0, length);
      const places = lines.get(kindOf(start)) ?? below.get(start);
      if (!places || (length === 0 && canonical !== "")) continue;
      const { prefix } = places.reduce((best, it) =>
        Math.abs(it.at - at) < Math.abs(best.at - at) ? it : best,
      );
      const numbers = start.match(/\d+/g) ?? [];
      return (
        prefix.replace(/\d+/g, (old) => numbers.shift() ?? old) +
        line.slice(length)
      );
    }
    return line;
  };
}
