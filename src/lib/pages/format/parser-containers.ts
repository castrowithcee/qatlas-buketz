/**
 * Quotes and lists without the copies the parser makes of all its events whenever an item follows another one or
 * something stands behind a list or quote. Both happen in ordinary pages.
 */

import type {
  Construct,
  Extension,
  State,
  TokenizeContext,
} from "micromark-util-types";
import { codeOf, forEach } from "./parser-limits";

export function containers(source: string): Extension {
  /** Where a line last began to differ from the quotes and lists that were open before it. */
  let unmatched: { context: TokenizeContext; offset: number } | undefined;

  const wrap = (name: string, character: string): Construct => {
    const original = (context: TokenizeContext) =>
      [context.parser.constructs.document[codeOf(character)]!]
        .flat()
        .find((construct) => construct.name === name)!;
    return {
      tokenize(effects, ok, nok) {
        return original(this).tokenize.call(this, effects, ok, nok);
      },
      continuation: {
        tokenize(effects, ok, nok) {
          const { offset } = this.now();
          const end: State = (code) => {
            unmatched = { context: this, offset };
            return nok(code);
          };
          // The next item begins a list of its own here. `joinLists` puts them together again.
          const next: State = (code) =>
            this.containerState!._closeFlow ? end(code) : ok(code);
          const { continuation } = original(this);
          return continuation!.tokenize.call(this, effects, next, end);
        },
      },
      exit(effects) {
        original(this).exit!.call(this, effects);
      },
    };
  };

  /**
   * An empty container that is gone at once. Where a new one begins, the parser ends the open ones without a copy.
   * Behind a blank line that is right for any text, because it continues no paragraph there.
   */
  const release: Construct = {
    tokenize(_effects, ok, nok) {
      return (code) => {
        const { offset } = this.now();
        const isHere =
          unmatched?.context === this &&
          unmatched.offset <= offset &&
          /^[ \t]*$/.test(source.slice(unmatched.offset, offset));
        if (!isHere || !isBehindBlank(source, offset)) return nok(code);
        unmatched = undefined;
        return ok(code);
      };
    },
  };

  return {
    document: {
      ...forEach(">", wrap("blockQuote", ">")),
      ...forEach("-+*0123456789", wrap("list", "-")),
      null: release,
    },
  };
}

/** Whether the line at a place, or the one before it, has nothing but the marks of quotes. */
function isBehindBlank(source: string, offset: number): boolean {
  const blank = /[ \t>]*(?:\n|$)/y;
  blank.lastIndex = offset;
  if (blank.test(source)) return true;
  const start = source.lastIndexOf("\n", offset - 1);
  if (start <= 0) return false;
  blank.lastIndex = source.lastIndexOf("\n", start - 1) + 1;
  return blank.test(source) && blank.lastIndex === start + 1;
}
