/** Limits that keep the time for parsing Markdown in step with its length. */

import type {
  Construct,
  Extension,
  State,
  Token,
  TokenizeContext,
} from "micromark-util-types";
import {
  MAX_BLOCKS,
  MAX_DEPTH,
  MAX_INLINE_LITERAL,
  MAX_PARAGRAPH_SYNTAX,
} from "./limits";

export type ReadLimit =
  | "markdown_too_large"
  | "too_many_blocks"
  | "too_deep"
  | "paragraph_too_complex"
  | "too_complex";

export class LimitError extends Error {
  constructor(
    readonly code: ReadLimit,
    /** In the Markdown, from 1. */
    readonly line: number,
    /** Missing where the limit is no plain number. */
    readonly limit?: number,
  ) {
    super(code);
  }
}

/** A level of quotes and lists takes at most 17 columns, so a container further right is deeper than any page. */
const MAX_CONTAINER_COLUMN = 17 * (MAX_DEPTH + 1);
/** A level has at most two directives, such as columns with a column, and a style may stand around the last block. */
const MAX_OPEN_DIRECTIVES = 2 * MAX_DEPTH + 1;
/** Lines the parser may copy again, see `rework`. */
const MAX_REWORK = 10_000_000;

export const codeOf = (character: string) => character.charCodeAt(0);

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
/** Characters of words, where a bare address may begin. */
export const WORD = `${LETTERS}${LETTERS.toUpperCase()}0123456789+-._`;
export function forEach(characters: string, ...construct: Construct[]) {
  return Object.fromEntries(
    Array.from(characters, (value) => [codeOf(value), construct]),
  );
}

/** Only looks at a character of the text, without splitting the text there. */
function watch(look: (context: TokenizeContext) => void): Construct {
  return {
    previous() {
      look(this);
      return false;
    },
    tokenize: (_effects, _ok, nok) => nok,
  };
}

/** Looks at the start of a line or container before the other constructs do. */
function check(look: (context: TokenizeContext) => void): Construct {
  return {
    tokenize(_effects, _ok, nok) {
      return (code) => {
        look(this);
        return nok(code);
      };
    },
  };
}

/**
 * Several constructs of the parser look back over everything before them, or ahead to the end of the text. In the
 * numbers a page needs that is harmless; beyond them these guards stop the parser.
 */
export function limits(source: string): Extension {
  const seen = new WeakMap<TokenizeContext, number>();
  const syntax = (context: TokenizeContext) => {
    const count = (seen.get(context) ?? 0) + 1;
    seen.set(context, count);
    if (count > MAX_PARAGRAPH_SYNTAX) {
      const { line } = context.now();
      throw new LimitError("paragraph_too_complex", line, MAX_PARAGRAPH_SYNTAX);
    }
  };
  /** A character that turns out to be text splits the text there, and the parser joins the parts one by one. */
  const split = (pattern: RegExp) =>
    watch((context) => {
      pattern.lastIndex = context.now().offset;
      if (!pattern.test(source)) syntax(context);
    });

  let reworked = 0;
  /** For each of these lines the parser copies its list of events, which grows with the lines before. */
  const rework = (line: number) => {
    reworked += line;
    if (reworked > MAX_REWORK) throw new LimitError("too_complex", line);
  };
  let items = 0;
  let lastItem: Token | undefined;
  let lastItemLine = 0;
  /** Each item and each line that begins with a new quote has a paragraph at least. */
  const item = (line: number) => {
    lastItemLine = line;
    if (++items > MAX_BLOCKS / 2) {
      throw new LimitError("too_many_blocks", line, MAX_BLOCKS);
    }
  };
  const newItem = (context: TokenizeContext) => {
    const prefix = context.events
      .slice(-4)
      .find(([, token]) => token.type === "listItemPrefix")?.[1];
    if (!prefix || prefix === lastItem) return;
    lastItem = prefix;
    item(context.now().line);
  };
  let lastLazyLine = 0;

  let definitions = 0;
  /** The parser searches all definitions for each new one. */
  const definition = (context: TokenizeContext) => {
    if (++definitions > 2 * MAX_BLOCKS) {
      throw new LimitError("too_complex", context.now().line);
    }
  };

  const underline = /(?:=+|-+)[ \t]*(?:\n|$)/y;
  const isNear = nearEnds(source);
  const literal: Construct = {
    tokenize(effects, ok, nok) {
      return (code) => {
        if (isNear(this.now().offset)) return nok(code);
        effects.enter("data");
        const rest: State = (next) => {
          if (next === code && code !== codeOf("<")) {
            effects.consume(next);
            return rest;
          }
          effects.exit("data");
          return ok(next);
        };
        effects.consume(code);
        return rest;
      };
    },
  };

  return {
    document: {
      ...forEach(
        ">-+*0123456789[",
        check((context) => {
          const { column, line, offset } = context.now();
          if (column > MAX_CONTAINER_COLUMN) {
            throw new LimitError("too_deep", line, MAX_DEPTH);
          }
          newItem(context);
          // A quote right in an item or quote may have no paragraph besides the one counted there.
          if (source.charAt(offset) === ">" && line !== lastItemLine) {
            item(line);
          }
        }),
      ),
      null: check(newItem),
    },
    contentInitial: forEach("[", check(definition)),
    flow: {
      ...forEach(
        "=-",
        check((context) => {
          const { line, offset } = context.now();
          // Below a paragraph it is the underline of a heading.
          underline.lastIndex = offset;
          if (context.interrupt && underline.test(source)) rework(line);
        }),
      ),
      null: check((context) => {
        const { line } = context.now();
        if (!context.parser.lazy[line] || line === lastLazyLine) return;
        lastLazyLine = line;
        rework(line);
      }),
    },
    text: {
      ...forEach("*_~[]:!", watch(syntax)),
      ...forEach("`<", watch(syntax), literal),
      ...forEach("&", split(/&(?:#\d{1,7}|#x[\da-f]{1,6}|amp|quot);/iy)),
      ...forEach("\\", split(/\\[\n!-/:-@[-`{-~]/y)),
    },
  };
}

/** Whether the inline HTML or inline code that starts at a place ends soon enough. */
function nearEnds(source: string) {
  const ticks = new Map<number, number[]>();
  for (const { 0: run, index } of source.matchAll(/`+/g)) {
    const places = ticks.get(run.length);
    if (places) places.push(index);
    else ticks.set(run.length, [index]);
  }
  const found = new Map<string, { from: number; at: number }>();
  const find = (end: string, from: number) => {
    const last = found.get(end);
    // The parser mostly moves forward, so the place found last mostly still holds.
    if (last && last.from <= from && from <= last.at) return last.at;
    const index = source.indexOf(end, from);
    const at = index === -1 ? Infinity : index;
    found.set(end, { from, at });
    return at;
  };
  return (offset: number) => {
    if (source.charAt(offset) === "`") {
      let size = 1;
      while (source.charAt(offset + size) === "`") size++;
      const places = ticks.get(size) ?? [];
      const from = offset + size;
      const at = places[firstIndex(places, (place) => place >= from)];
      return at !== undefined && at - from <= MAX_INLINE_LITERAL;
    }
    const end = source.startsWith("<!--", offset)
      ? "-->"
      : source.startsWith("<?", offset)
        ? "?>"
        : source.startsWith("<![CDATA[", offset)
          ? "]]>"
          : ">";
    return find(end, offset + 1) - offset <= MAX_INLINE_LITERAL;
  };
}

/** The first index of a sorted list from which on the condition holds. */
function firstIndex<T>(list: T[], holds: (value: T) => boolean): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (holds(list[middle]!)) high = middle;
    else low = middle + 1;
  }
  return low;
}

/** How much a directive that never ends counts against `MAX_OPEN_DIRECTIVES`, since everything below is inside. */
const UNCLOSED = 4;

interface Container {
  start: number;
  end: number;
  /** Directives around it with itself. */
  open: number;
}

/** The parser works through nested directives level by level, so the ones around a directive are known before it. */
export function limitNesting(directive: Construct): Construct {
  const levels: Container[][] = [];
  return {
    ...directive,
    tokenize(effects, ok, nok) {
      const { offset: start, line } = this.now();
      const around = (level: Container[]) => {
        const before = level[firstIndex(level, (it) => it.start >= start) - 1];
        return before && before.end > start ? before : undefined;
      };
      const end: State = (code) => {
        if (!this.interrupt) {
          let level = levels.length;
          let parent: Container | undefined;
          while (level > 0 && !(parent = around(levels[level - 1]!))) level--;
          // With a closing fence the last events are the ends of fence, content and directive.
          const last: string[] = this.events
            .slice(-3)
            .map(([, token]) => token.type);
          const isUnclosed =
            last[1] === "directiveContainerContent" &&
            last[0] !== "directiveContainerFence";
          const open = (parent?.open ?? 0) + (isUnclosed ? UNCLOSED : 1);
          if (open > MAX_OPEN_DIRECTIVES) {
            throw new LimitError("too_deep", line, MAX_DEPTH);
          }
          (levels[level] ??= []).push({ start, end: this.now().offset, open });
        }
        return ok(code);
      };
      return directive.tokenize.call(this, effects, end, nok);
    },
  };
}
