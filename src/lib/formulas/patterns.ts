import { RE2JS } from "re2js";
import { fail } from "./errors";
import type { Param } from "./functions/define";
import {
  MAX_PATTERN_LENGTH,
  MAX_PATTERN_SIZE,
  PATTERN_WORK_PER_STEP,
} from "./limits";
import type { Run } from "./run";

/**
 * Regular expressions of RE2, whose time grows with the text and never explodes. They cost steps
 * for their size once, and for their size times the length of the text whenever they are used.
 */

const TOO_LARGE = "Das Muster ist zu lang";

/** The last ones by their source, for the next entry. Only saves time, the steps stay the same. */
const compiled = new Map<string, RE2JS>();
const MAX_COMPILED = 20;

/** At least the size of the program, in which every repeat is written out. */
function estimateSize(source: string): number {
  let factor = 1;
  for (const [, least, most] of source.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
    factor *= Math.max(1, Number(most || least));
    // RE2 refuses more than this.
    if (factor > 1000) return source.length * 1000;
  }
  return source.length * factor;
}

function compile(source: string, run: Run): RE2JS | string {
  const paid = run.patterns.get(source);
  if (paid) return paid;
  const size = estimateSize(source);
  if (source.length > MAX_PATTERN_LENGTH || size > 5 * MAX_PATTERN_SIZE) {
    return TOO_LARGE;
  }
  run.spend(size);
  let pattern = compiled.get(source);
  if (!pattern) {
    try {
      pattern = RE2JS.compile(source);
    } catch {
      return "Das Muster ist kein gültiger regulärer Ausdruck";
    }
    if (pattern.programSize() > MAX_PATTERN_SIZE) return TOO_LARGE;
    if (compiled.size >= MAX_COMPILED) {
      compiled.delete(compiled.keys().next().value!);
    }
    compiled.set(source, pattern);
  }
  run.patterns.set(source, pattern);
  return pattern;
}

const sourceOf = (value: unknown) => (typeof value === "string" ? value : "");

/** Spends the steps for a text of this length and returns what to match it with. */
export type Pattern = (length: number) => RE2JS;

export const pattern: Param<Pattern> = {
  needs: "ein Muster als Text",
  accepts: ({ kind }) =>
    kind === "text" || kind === "blank" || kind === "unknown",
  problem(value, run) {
    const read = compile(sourceOf(value), run);
    return typeof read === "string" ? read : null;
  },
  read(value, run) {
    const read = compile(sourceOf(value), run);
    if (typeof read === "string") return fail("invalid_argument", read);
    return (length) => {
      run.spend((read.programSize() * (length + 1)) / PATTERN_WORK_PER_STEP);
      return read;
    };
  },
};
