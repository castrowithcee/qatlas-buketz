/** Text with its marks and objects to Markdown. */

import { addressAt } from "./address";
import { canonicalInline, markKey } from "./canonical";
import { MAX_INLINE_LITERAL, MAX_PARAGRAPH_SYNTAX } from "./limits";
import type { Inline, Mark, ReferenceKind } from "./types";

/** What a page can point to. */
export type ObjectKind = ReferenceKind | "base" | "app" | "board" | "account";
/** `short_id`: a task by what somebody wrote. Only what a reader is shown asks for it, no page points to it. */
export type TitleKind = ObjectKind | "short_id";
/** The title of an object, as the reader may see it. Null once it is deleted for good. */
export type Titles = (kind: TitleKind, id: string) => string | null | undefined;

export const NO_TITLE = "Keine Berechtigung";
export const DELETED_TITLE = "Gelöscht";
/** Characters of a title or of the text of an unknown block. Titles in the app have at most as many. */
const MAX_AID_LENGTH = 500;

export interface InlineOptions {
  titles?: Titles;
  /**
   * `paragraph` starts a line and may have several, `item` stands after `[ ]`, `line` stands in a heading or cell,
   * `label` in the brackets of a directive.
   */
  place: "paragraph" | "item" | "line" | "label";
  inCell?: boolean;
}

type Piece =
  | { kind: "text"; text: string }
  /** Finished Markdown that begins and ends with punctuation. */
  | { kind: "raw"; value: string; bracket?: "opens" | "closes" }
  | { kind: "code"; value: string }
  | { kind: "break"; newLine: boolean }
  | { kind: "run"; value: string; opens: boolean };

const RUNS: Partial<Record<Mark["type"], string>> = {
  bold: "**",
  italic: "*",
  strike: "~~",
};

export function writeInline(nodes: Inline[], options: InlineOptions): string {
  return joinPieces(toPieces(canonicalInline(nodes), options), options);
}

/** What a text needs of `MAX_PARAGRAPH_SYNTAX`. */
export function countSyntax(nodes: Inline[], options: InlineOptions): number {
  return syntaxOf(toPieces(canonicalInline(nodes), options));
}

const syntaxOf = (pieces: Piece[]) =>
  pieces.filter(
    (piece) =>
      piece.kind !== "text" && !(piece.kind === "break" && piece.newLine),
  ).length;

/** Text in the brackets of a directive, without any marks. */
export function writeLabel(text: string, inCell = false): string {
  const nodes: Inline[] = text === "" ? [] : [{ type: "text", text }];
  return writeInline(nodes, { place: "label", inCell });
}

/** Text that is only there to be read. It is not read back, so it can be shortened and tidied up. */
export function writeAid(text: string, inCell = false): string {
  // Cut before the replacement too, because text without a limit may be long.
  const start = text.slice(0, 10 * MAX_AID_LENGTH).toWellFormed();
  const characters = Array.from(start.replace(/[\s\p{Cc}]+/gu, " ").trim());
  const isLong =
    characters.length > MAX_AID_LENGTH || start.length < text.length;
  return writeLabel(
    isLong
      ? `${characters.slice(0, MAX_AID_LENGTH - 1).join("")}…`
      : characters.join(""),
    inCell,
  );
}

export function writeTitle(
  title: string | null | undefined,
  inCell = false,
): string {
  if (title === null) return writeAid(DELETED_TITLE, inCell);
  return writeAid(title?.trim() ? title : NO_TITLE, inCell);
}

/** Attributes of a directive in braces. An `id` stands first in its short form. */
export function writeAttributes(
  attributes: Record<string, string | number | undefined>,
): string {
  const parts = Object.entries(attributes)
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) =>
      name === "id"
        ? `#${value}`
        : `${name}="${encodeAmpersand(String(value), true).replace(/["[\]|]/g, reference)}"`,
    );
  return parts.length > 0 ? `{${parts.join(" ")}}` : "";
}

/** A character reference keeps a character that has a meaning in Markdown at its place. */
function reference(character: string): string {
  return character === '"'
    ? "&quot;"
    : `&#x${character.codePointAt(0)!.toString(16).toUpperCase()};`;
}

/** In attributes some references also count without their semicolon. */
function encodeAmpersand(value: string, isAttribute = false): string {
  return value.replace(
    isAttribute
      ? /&(?=#|[a-z][a-z\d]*(?![a-z\d=]))/gi
      : /&(?=#[\dx]|[a-z][a-z\d]{0,31};)/gi,
    "&amp;",
  );
}

function toPieces(items: Inline[], options: InlineOptions): Piece[] {
  const pieces: Piece[] = [];
  const { inCell = false } = options;
  const ends = markEnds(items);
  const open: { key: string; mark: Mark }[] = [];

  const close = (from: number) => {
    for (const { mark } of open.splice(from).reverse()) {
      const run = RUNS[mark.type];
      pieces.push(
        run
          ? { kind: "run", value: run, opens: false }
          : { kind: "raw", value: closing(mark), bracket: "closes" },
      );
    }
  };

  items.forEach((item, index) => {
    const marks = new Map(
      ((item.marks ?? []) as Mark[]).map((mark) => [markKey(mark), mark]),
    );
    const isCode = marks.delete('["code"]');
    const first = open.findIndex(({ key }) => !marks.has(key));
    if (first !== -1) close(first);
    const missing = [...marks]
      .filter(([key]) => !open.some((it) => it.key === key))
      // The longest one outside, so that it does not have to be closed and opened again.
      .toSorted(([a], [b]) => ends[index]!.get(b)! - ends[index]!.get(a)!);
    for (const [key, mark] of missing) {
      const run = RUNS[mark.type];
      pieces.push(
        run
          ? { kind: "run", value: run, opens: true }
          : { kind: "raw", value: OPENING[mark.type]!, bracket: "opens" },
      );
      open.push({ key, mark });
    }

    if (isCode) {
      const inLabel =
        options.place === "label" ||
        open.some(({ mark }) => OPENING[mark.type]?.startsWith(":"));
      const inLink = open.some(({ mark }) => mark.type === "link");
      if (
        item.type === "text" &&
        fitsCode(item.text, { inLabel, inLink, inCell })
      ) {
        pieces.push({ kind: "code", value: writeCode(item.text, inCell) });
      } else {
        pieces.push(
          { kind: "raw", value: ":code[", bracket: "opens" },
          toPiece(item, options),
          { kind: "raw", value: "]", bracket: "closes" },
        );
      }
    } else {
      pieces.push(toPiece(item, options));
    }
  });
  close(0);

  // At the edge of a paragraph or mark a line ending would not count as a break.
  const isEdge = (piece: Piece | undefined, side: "opens" | "closes") =>
    !piece ||
    piece.kind === "break" ||
    (piece.kind === "run" && piece.opens === (side === "opens")) ||
    (piece.kind === "raw" && piece.bracket === side);
  pieces.forEach((piece, index) => {
    if (piece.kind !== "break") return;
    piece.newLine =
      options.place !== "line" &&
      !isEdge(pieces[index - 1], "opens") &&
      !isEdge(pieces[index + 1], "closes");
  });
  return pieces;
}

/** For each item the index at which each of its marks ends. */
function markEnds(items: Inline[]): Map<string, number>[] {
  const ends: Map<string, number>[] = [];
  for (let index = items.length - 1; index >= 0; index--) {
    ends[index] = new Map(
      ((items[index]!.marks ?? []) as Mark[]).map((mark) => {
        const key = markKey(mark);
        return [key, ends[index + 1]?.get(key) ?? index];
      }),
    );
  }
  return ends;
}

const OPENING: Partial<Record<Mark["type"], string>> = {
  link: "[",
  underline: ":u[",
  color: ":color[",
};

function closing(mark: Mark): string {
  if (mark.type === "color") return `]${writeAttributes(mark.attrs)}`;
  if (mark.type !== "link") return "]";
  const { href, title } = mark.attrs;
  const address = encodeAmpersand(href).replace(/[[\]|]/g, reference);
  const target = /[()<>]/.test(address)
    ? `<${address.replace(/[<>]/g, reference)}>`
    : address;
  const suffix = title
    ? ` "${encodeAmpersand(title.replaceAll("\\", "\\\\")).replace(/["[\]|]/g, reference)}"`
    : "";
  return `](${target}${suffix})`;
}

function toPiece(item: Inline, { titles, inCell }: InlineOptions): Piece {
  switch (item.type) {
    case "text":
      return { kind: "text", text: item.text };
    case "hardBreak":
      return { kind: "break", newLine: false };
    case "reference": {
      const { kind, target } = item.attrs;
      const title = writeTitle(titles?.(kind, target), inCell);
      const value = `:ref[${title}]${writeAttributes({ [kind]: target })}`;
      return { kind: "raw", value };
    }
    case "weblink": {
      const { href, title = "" } = item.attrs;
      const value = `:web[${writeLabel(title, inCell)}]${writeAttributes({ href })}`;
      return { kind: "raw", value };
    }
    case "mention": {
      const { account } = item.attrs;
      const title = writeTitle(titles?.("account", account), inCell);
      const value = `:mention[${title}]${writeAttributes({ account })}`;
      return { kind: "raw", value };
    }
  }
}

/** Whether backticks keep the text. Otherwise it is written as `:code[…]`, where characters can be escaped. */
function fitsCode(
  text: string,
  { inLabel, inLink, inCell }: Record<"inLabel" | "inLink" | "inCell", boolean>,
): boolean {
  // At the start of a paragraph a link would read as a definition, `[text]: address`.
  if (inLink && text.includes("]:")) return false;
  // A cell ends at a pipe even inside backticks, and `\|` stands for the pipe alone.
  if (inCell && text.includes("\\|")) return false;
  if (inLabel) {
    // The parser finds the end of a label by its brackets, also those inside backticks.
    if (/\\[\\[\]]/.test(text)) return false;
    let depth = 0;
    for (const [bracket] of text.matchAll(/[[\]]/g)) {
      depth += bracket === "[" ? 1 : -1;
      if (depth < 0 || depth > 8) return false;
    }
    if (depth !== 0) return false;
  }
  return text.length < MAX_INLINE_LITERAL / 2;
}

export function longestMatch(text: string, pattern: RegExp): number {
  let longest = 0;
  for (const [match] of text.matchAll(pattern)) {
    longest = Math.max(longest, match.length);
  }
  return longest;
}

function writeCode(text: string, inCell: boolean): string {
  const fence = "`".repeat(longestMatch(text, /`+/g) + 1);
  // One space on both sides is no part of the code.
  const pad =
    /^`|`$/.test(text) || (/^ .* $/.test(text) && /[^ ]/.test(text)) ? " " : "";
  const value = inCell ? text.replaceAll("|", "\\|") : text;
  return fence + pad + value + pad + fence;
}

type Edge = "space" | "punctuation" | "letter" | "unsure";

/** How the rules for `**` and the like see a character. */
function edgeOf(character: string | undefined): Edge {
  if (character === undefined || /\s/.test(character)) return "space";
  if (/[\p{P}\p{S}]/u.test(character)) {
    // The parser looks at the halves of such a character, other parsers at the whole.
    return character.length > 1 ? "unsure" : "punctuation";
  }
  return character.length > 1 ? "unsure" : "letter";
}

/** The texts whose first or last character has to be written as a character reference. */
interface Encoded {
  first: Set<number>;
  last: Set<number>;
}

const firstCharacter = (text: string) => Array.from(text.slice(0, 2))[0];
const lastCharacter = (text: string) => Array.from(text.slice(-2)).at(-1);

/**
 * `**` and the like only count next to certain characters: inside of a mark there must be no whitespace, and if there
 * is punctuation inside, there must be no letter outside. A character reference counts as punctuation.
 */
function encodeEdges(pieces: Piece[]): Encoded {
  const first = new Set<number>();
  const last = new Set<number>();
  const isSingle = (text: string) => firstCharacter(text) === text;
  const edge = (index: number, isLeft: boolean): Edge => {
    const piece = pieces[index];
    if (!piece) return "space";
    if (piece.kind !== "text") return "punctuation";
    const { text } = piece;
    const isEncoded =
      (isLeft ? last : first).has(index) ||
      (isSingle(text) && (first.has(index) || last.has(index)));
    if (isEncoded) return "punctuation";
    return edgeOf(isLeft ? lastCharacter(text) : firstCharacter(text));
  };

  /** Start of each group of runs without anything between them. */
  const groups: number[] = [];
  pieces.forEach(({ kind }, index) => {
    if (kind === "run" && pieces[index - 1]?.kind !== "run") groups.push(index);
  });
  const groupStart = (index: number) => {
    while (pieces[index - 1]?.kind === "run") index--;
    return index;
  };
  const encode = (set: Set<number>, index: number) => {
    set.add(index);
    // The only character of a text touches the runs on both sides.
    if (!isSingle((pieces[index] as { text: string }).text)) return;
    if (pieces[index - 1]?.kind === "run") groups.push(groupStart(index - 1));
    if (pieces[index + 1]?.kind === "run") groups.push(index + 1);
  };

  while (groups.length > 0) {
    const start = groups.pop()!;
    let end = start;
    let opens = false;
    let closes = false;
    const characters = new Set<string>();
    for (; pieces[end]?.kind === "run"; end++) {
      const run = pieces[end] as Extract<Piece, { kind: "run" }>;
      if (run.opens) opens = true;
      else closes = true;
      characters.add(run.value.charAt(0));
    }
    const left = edge(start - 1, true);
    const right = edge(end, false);
    const isPlain = characters.size === 1;
    let encodesLeft: boolean;
    let encodesRight: boolean;
    if (opens && closes) {
      const isPlainInside = left === "letter" && right === "letter";
      encodesLeft = encodesRight = !isPlainInside;
    } else if (opens) {
      encodesRight = right === "space";
      encodesLeft = !(right === "letter" && isPlain) && left !== "space";
    } else {
      encodesLeft = left === "space";
      encodesRight = !(left === "letter" && isPlain) && right !== "space";
    }
    if (encodesLeft && left !== "punctuation") encode(last, start - 1);
    if (encodesRight && right !== "punctuation") encode(first, end);
  }
  return { first, last };
}

function joinPieces(
  pieces: Piece[],
  { place, inCell = false }: InlineOptions,
): string {
  const isEnd = (piece: Piece | undefined) => !piece || piece.kind === "break";
  const encoded = encodeEdges(pieces);
  pieces.forEach((piece, index) => {
    if (piece.kind !== "text") return;
    // The parser drops whitespace at both ends of a line.
    if (isEnd(pieces[index - 1]) && /^\s/.test(piece.text)) {
      encoded.first.add(index);
    }
    if (isEnd(pieces[index + 1]) && /\s$/.test(piece.text)) {
      encoded.last.add(index);
    }
  });

  // Some characters mostly mean nothing and stay as they are, but the parser counts each of them.
  const escapesAll =
    syntaxOf(pieces) +
      pieces.reduce(
        (sum, piece) =>
          piece.kind === "text"
            ? sum + (piece.text.match(/[_:!&<]/g)?.length ?? 0)
            : sum,
        0,
      ) >
    MAX_PARAGRAPH_SYNTAX;

  const firstOf = (index: number) => {
    const piece = pieces[index];
    if (!piece || piece.kind === "text") return "";
    if (piece.kind === "break") return piece.newLine ? "" : ":";
    return piece.value.charAt(0);
  };
  const values = pieces.map((piece, index) => {
    if (piece.kind === "break") return piece.newLine ? "\\\n" : ":br[]";
    if (piece.kind !== "text") return piece.value;
    const previous = pieces[index - 1];
    return escapeText(piece.text, {
      previous: !previous
        ? ""
        : previous.kind === "break"
          ? "]"
          : "value" in previous
            ? previous.value
            : "",
      next: firstOf(index + 1),
      isLineStart: previous
        ? previous.kind === "break" && previous.newLine
        : place === "paragraph",
      isHeadingEnd: place === "line" && index === pieces.length - 1,
      inCell,
      escapesAll,
      encodeFirst: encoded.first.has(index),
      encodeLast: encoded.last.has(index),
    });
  });

  // The parser takes at most 999 escaped brackets and backslashes in a label.
  const escaped = /\\([\\[\]])/g;
  let count = 0;
  const isCode = (index: number) => pieces[index]!.kind === "code";
  values.forEach((value, index) => {
    if (!isCode(index)) count += value.match(escaped)?.length ?? 0;
  });
  return count <= 900
    ? values.join("")
    : values
        .map((value, index) =>
          isCode(index)
            ? value
            : value.replace(escaped, (_, character) => reference(character)),
        )
        .join("");
}

interface TextContext {
  /** Markdown right before the text, and the first character after it. */
  previous: string;
  next: string;
  isLineStart: boolean;
  isHeadingEnd: boolean;
  inCell: boolean;
  escapesAll: boolean;
  encodeFirst: boolean;
  encodeLast: boolean;
}

/** Everything that can begin a block, or turn the line before into one, at the start of a line. */
const LINE_START = /^(?:#{1,6}(?:\s|$)|>|[-+](?:\s|$)|::|[-=:|\s]+$)/;
const NUMBERED_START = /^(\d{1,9})(?=[.)](?:\s|$))/;

/** A name of a directive, as the parser sees it: any letters, and both halves of a character outside the BMP. */
const DIRECTIVE_NAME = /(?:[^\s\p{P}\p{S}]|[\u{10000}-\u{10FFFF}]|[-_])+/uy;

function escapeText(text: string, context: TextContext): string {
  const { previous, next } = context;
  // Only the parser of bare addresses reads this text, and it takes the characters as they are.
  if (previous === "[" && next === "]" && !/[[\]]/.test(text)) {
    if (addressAt(text, 0, previous)?.length === text.length) return text;
  }

  let start = "";
  let end = "";
  let middle = text;
  if (context.encodeFirst) {
    const first = firstCharacter(middle)!;
    start = reference(first);
    middle = middle.slice(first.length);
  }
  if (context.encodeLast && middle !== "") {
    const last = lastCharacter(middle)!;
    end = reference(last);
    middle = middle.slice(0, -last.length);
  }
  const follows = end === "" ? next : "&";

  const isColonActive = (index: number) => {
    if (/https?$/i.test(middle.slice(Math.max(0, index - 5), index))) {
      if (middle.startsWith("//", index + 1)) return true;
    }
    DIRECTIVE_NAME.lastIndex = index + 1;
    const hasName = DIRECTIVE_NAME.test(middle);
    const after = hasName ? DIRECTIVE_NAME.lastIndex : index + 1;
    const character = after < middle.length ? middle.charAt(after) : follows;
    return hasName
      ? // A bracket of the text gets its own backslash.
        character === "{" || (character === "[" && after === middle.length)
      : character === ":" && after === middle.length;
  };
  const escape = (match: string, index: number) => {
    if (match === ":" && !isColonActive(index)) return match;
    if (match === "!" && follows !== "[") return match;
    if (match.startsWith("_")) {
      const isLetter = (at: number) => /[\p{L}\p{N}]/u.test(middle.charAt(at));
      return isLetter(index - 1) && isLetter(index + match.length)
        ? match
        : "\\_".repeat(match.length);
    }
    return `\\${match}`;
  };
  let value = context.escapesAll
    ? middle.replace(
        /[\\*`~[\]_:!&<]|(?<=www)\.|(?<=[\w.+-])@(?=[\w-]+\.[\w-])/gi,
        "\\$&",
      )
    : middle.replace(
        /[\\*`~[\]]|_+|<(?=[a-z/!?]|$)|&(?=#|[a-z][a-z\d]{0,31};)|:|!$|(?<=www)\.|(?<=[\w.+-])@(?=[\w-]+\.[\w-])/gi,
        escape,
      );
  if (context.inCell) value = value.replaceAll("|", "\\|");
  if (context.isHeadingEnd && end === "") {
    value = value.replace(/(^|\s)(#+)$/, "$1\\$2");
  }
  if (start === "") {
    if (context.isLineStart && NUMBERED_START.test(middle)) {
      value = value.replace(NUMBERED_START, "$1\\");
    } else if (
      (context.isLineStart && LINE_START.test(middle)) ||
      (previous.endsWith("]") && middle.startsWith("{")) ||
      (previous.endsWith("[") && middle.startsWith("^"))
    ) {
      if (!value.startsWith("\\")) value = `\\${value}`;
    }
  }
  return start + value + end;
}
