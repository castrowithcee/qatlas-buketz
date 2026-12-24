import { RE2JS, type Matcher } from "re2js";
import { fail } from "./errors";
import type { Param } from "./functions/define";
import {
  CLASS_STEPS,
  MAX_PATTERN_LENGTH,
  MAX_PATTERN_SIZE,
  PATTERN_WORK_PER_STEP,
  SCANNED_PER_STEP,
} from "./limits";
import type { Run } from "./run";

/**
 * Regular expressions of RE2, whose time grows with the text and never explodes. They cost steps
 * for their size once, and for every search their size times what it reads of the text.
 */

const TOO_LARGE = "Das Muster ist zu lang";

/** The last ones by their source, for the next entry. Only saves time, the steps stay the same. */
const compiled = new Map<string, RE2JS>();
const MAX_COMPILED = 20;

/** At least the size of the program, in which every repeat is written out, and more for \p{L}. */
function estimateSize(source: string): number {
  let factor = 1;
  for (const [, least, most] of source.matchAll(/\{(\d+)(?:,(\d*))?\}/g)) {
    factor *= Math.max(1, Number(most || least));
    // RE2 refuses more than this.
    if (factor > 1000) return source.length * 1000;
  }
  const classes = source.match(/\\p/gi)?.length ?? 0;
  return source.length * factor + classes * CLASS_STEPS;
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

/** What the engine reads a character about so often for: to look at it and at its neighbours. */
const READS = 3;

/**
 * Tells what is read of it. How far a search looks behind its match depends on the pattern and the
 * text, and it can be all the rest every time.
 */
class CountedText extends String {
  private price = 0;
  private left = 0;

  constructor(
    private readonly text: string,
    private readonly run: Run,
  ) {
    super(text);
  }

  /** Before a search with so many instructions. It never costs more than all of them everywhere. */
  begin(instructions: number, length: number) {
    this.price = instructions / PATTERN_WORK_PER_STEP / READS;
    this.left = (instructions * (length + 1)) / PATTERN_WORK_PER_STEP;
  }

  override charCodeAt(at: number): number {
    const steps = Math.min(this.price, this.left);
    this.left -= steps;
    this.run.spend(steps);
    return this.text.charCodeAt(at);
  }

  /** How the engine looks for fixed parts of the pattern before anything else. */
  override indexOf(search: string, from = 0): number {
    const at = this.text.indexOf(search, from);
    const scanned = (at < 0 ? this.text.length : at) - from;
    this.run.spend((scanned * search.length) / SCANNED_PER_STEP);
    return at;
  }
}

/** The matches of a pattern in a text, one after the other. */
export class Search {
  private readonly text: CountedText;
  private readonly matcher: Matcher;
  private hasGroups = false;
  /** Of the match that was found last. */
  start = 0;
  end = 0;

  constructor(
    private readonly pattern: RE2JS,
    text: string,
    private readonly run: Run,
  ) {
    this.text = new CountedText(text, run);
    // The engine takes every kind of string, its types only the plain one.
    this.matcher = pattern.matcher(this.text as unknown as string);
  }

  find(): boolean {
    this.run.spend(1);
    this.text.begin(this.pattern.programSize(), this.text.length - this.end);
    if (!this.matcher.find()) return false;
    this.hasGroups = false;
    this.start = this.matcher.start();
    this.end = this.matcher.end();
    return true;
  }

  /** Undefined when the pattern has no such group. */
  group(number: number): string | undefined {
    const count = this.pattern.groupCount();
    if (number > count) return undefined;
    if (number > 0 && !this.hasGroups) {
      this.hasGroups = true;
      // Matches again, and every instruction remembers all groups.
      this.text.begin(
        this.pattern.programSize() * (1 + count / 8),
        this.text.length - this.start,
      );
    }
    return this.matcher.group(number) ?? "";
  }
}

export const pattern: Param<(text: string) => Search> = {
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
    return (text) => new Search(read, text, run);
  },
};
