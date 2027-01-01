/**
 * The description of a task: blocks of the smaller schema like a page, and beside them the Markdown its author wrote,
 * character for character. Editors change only the blocks. The Markdown is only written here, never merged.
 */

import * as Y from "yjs";
import { FORMAT_VERSION, type Page } from "../format/types";
import { checkPage } from "../format/validate";
import { pageToMarkdown } from "../format/write";
import { legacyState, readAnyText } from "./legacy";
import { mergeWrite } from "./merge";
import { prepareWrite, type Plan } from "./prepare";
import { repairIds } from "./repair";
import { MARKDOWN } from "./shape";
import {
  failed,
  guarded,
  toStoredChange,
  type Failure,
  type LimitFailure,
  type StateFailure,
  type StoredChange,
} from "./source";
import { loadDoc, readState, StateError } from "./state";
import { apply, diffText, rebase, withoutShared, type Hunk } from "./text-diff";
import { isTextOf, writeText } from "./text-output";
import { trimEnds } from "../format/trim-ends";

/** Only for the conversion, which has to give the same bytes every time. */
const CLIENT_ID = 1;

/** One revision of a description as it is stored. */
export type DescriptionSource =
  /** Written before there was a log. */
  | { format: 0; taskId: string; text: string }
  /** The last checkpoint and every change after it, up to this revision. */
  | { format: number; updates: Uint8Array[] };

type StoredSource = { format: number; updates: Uint8Array[] };

export type DescriptionFailure =
  | StateFailure
  | { code: "newer_format" }
  /** Only the state with all that was ever removed can become too large. The text alone never is. */
  | LimitFailure;

/** The same bytes every time, for the checkpoint of revision 0. */
export function descriptionState(input: {
  taskId: string;
  text: string;
}): Uint8Array {
  const { taskId, text } = input;
  const doc = loadDoc([legacyState(taskId, text, "text")]);
  doc.clientID = CLIENT_ID;
  doc.getMap(MARKDOWN).set("text", text);
  return Y.encodeStateAsUpdate(doc);
}

export type CompactDescriptionResult =
  { ok: true; state: Uint8Array } | Failure<StateFailure>;

/** A checkpoint and the changes after it as one state of the same format, without the text they removed. */
export function compactDescription(
  updates: Uint8Array[],
): CompactDescriptionResult {
  return guarded(() => ({
    ok: true,
    state: Y.encodeStateAsUpdate(loadDoc(updates)),
  }));
}

function toStored(source: DescriptionSource): {
  stored: StoredSource;
  converted: Uint8Array | null;
} {
  if ("updates" in source) return { stored: source, converted: null };
  const converted = descriptionState(source);
  return {
    stored: { format: FORMAT_VERSION, updates: [converted] },
    converted,
  };
}

function readDescription(updates: Uint8Array[]): { text: string; page: Page } {
  const doc = loadDoc(updates);
  const state = readState(doc, FORMAT_VERSION);
  repairIds(state);
  if (!checkPage(state.page, "text").ok) throw new StateError();
  const written = doc.getMap(MARKDOWN).get("text") ?? "";
  if (typeof written !== "string") throw new StateError();
  return { text: writeText(written, state.page), page: state.page };
}

export type OpenDescriptionResult =
  { ok: true; text: string } | Failure<StateFailure | { code: "newer_format" }>;

export function openDescription(
  source: DescriptionSource,
): OpenDescriptionResult {
  if (source.format > FORMAT_VERSION) return failed({ code: "newer_format" });
  if ("text" in source) return { ok: true, text: source.text };
  return guarded(() => ({
    ok: true,
    text: readDescription(source.updates).text,
  }));
}

export interface PrepareDescriptionInput {
  /** The revision the author has read. */
  base: DescriptionSource;
  text: string;
}

/** Only for `mergeDescription`. */
export interface DescriptionPlan {
  base: StoredSource;
  baseText: string;
  text: string;
  /** Null if only the spelling is different. */
  blocks: Plan | null;
}

export type PrepareDescriptionResult =
  | {
      ok: true;
      /** For a base in format 0 its Yjs state. It has to be stored too, `change` builds on it. */
      converted: Uint8Array | null;
      /** To be stored if the task still has the base revision, `null` if the text is the same. */
      change: StoredChange | null;
      /** For `mergeDescription` if the task has a newer revision, `null` like `change`. */
      plan: DescriptionPlan | null;
    }
  | Failure<DescriptionFailure>;

export function prepareDescription({
  base,
  text,
}: PrepareDescriptionInput): PrepareDescriptionResult {
  return guarded((): PrepareDescriptionResult => {
    if (base.format > FORMAT_VERSION) return failed({ code: "newer_format" });
    const { stored, converted } = toStored(base);
    const baseText = readDescription(stored.updates).text;
    // Who read it may have got it without the whitespace at the ends.
    if (trimEnds(text) === trimEnds(baseText)) {
      return { ok: true, converted, change: null, plan: null };
    }
    const blocks = prepareBlocks(stored, text);
    if (!blocks.ok) return blocks;
    const result = storeText(stored, blocks.change, text);
    if (!result.ok) return result;
    return {
      ok: true,
      converted,
      change: result.change,
      plan: { base: stored, baseText, text, blocks: blocks.plan },
    };
  });
}

function prepareBlocks(
  base: StoredSource,
  text: string,
):
  | { ok: true; change: StoredChange | null; plan: Plan | null }
  | Failure<DescriptionFailure> {
  const write = (markdown: string) =>
    prepareWrite({ base, markdown, allowLoss: "all", schema: "text" });
  let result = write(text);
  // Beyond the limits it stands in one code block, as in a description that was there before.
  if (!result.ok && !isFinal(result.error)) {
    result = write(pageToMarkdown(readAnyText("", text, "text").page));
  }
  if (result.ok) return result;
  return isFinal(result.error)
    ? failed(result.error)
    : failed({ code: "invalid_state" });
}

const isFinal = (error: { code: string }): error is DescriptionFailure =>
  error.code === "newer_format" ||
  error.code === "invalid_state" ||
  ("of" in error && error.of === "state");

/** The change of the blocks and the Markdown as one. */
function storeText(
  before: StoredSource,
  change: StoredChange | null,
  text: string,
): { ok: true; change: StoredChange } | Failure<LimitFailure> {
  const updates = change ? [change.update] : [];
  const doc = loadDoc([...before.updates, ...updates]);
  doc.on("update", (update: Uint8Array) => updates.push(update));
  const map = doc.getMap(MARKDOWN);
  if (map.get("text") !== text) map.set("text", text);
  return toStoredChange(doc, updates, change?.blocks ?? [], before);
}

export interface MergeDescriptionInput {
  /** The revision that is stored now. */
  current: DescriptionSource;
  plan: DescriptionPlan;
  /** `blocks` of every change since the base. */
  changedBlocks: string[];
}

export type MergeDescriptionResult =
  | {
      ok: true;
      /** Null if the text already has all of it. */
      change: StoredChange | null;
      text: string;
      /** Blocks that both have changed. */
      merged: string[];
    }
  /** The author has to read again. Nothing is stored. */
  | Failure<{ code: "block_conflict"; blocks: string[] } | DescriptionFailure>;

export function mergeDescription(
  input: MergeDescriptionInput,
): MergeDescriptionResult {
  return guarded((): MergeDescriptionResult => {
    const { plan, changedBlocks } = input;
    const { base, baseText, text } = plan;
    if (input.current.format > FORMAT_VERSION) {
      return failed({ code: "newer_format" });
    }
    const current = toStored(input.current).stored;
    const { text: currentText, page } = readDescription(current.updates);

    const ours = diffText(baseText, currentText);
    const all = diffText(baseText, text);
    // What both have written in the same place would otherwise stand there twice.
    const theirs = withoutShared([ours, currentText], [all, text]);
    if (theirs.length === 0) {
      return { ok: true, change: null, text: currentText, merged: [] };
    }
    const joined = joinText(currentText, ours, theirs, text);
    /** The joined text as an ordinary write, where the blocks cannot be joined. */
    const rewrite = (value: string): MergeDescriptionResult => {
      const blocks = prepareBlocks(current, value);
      if (!blocks.ok) return blocks;
      const result = storeText(current, blocks.change, value);
      return result.ok ? { ...result, text: value, merged: [] } : result;
    };

    let { blocks } = plan;
    const own = apply(baseText, theirs, text);
    const isPart = own !== text;
    if (isPart) {
      const prepared = prepareBlocks(base, own);
      if (!prepared.ok) return prepared;
      blocks = prepared.plan;
    }
    let change: StoredChange | null = null;
    let merged: string[] = [];
    let after = page;
    if (blocks) {
      const result = mergeWrite({
        current,
        plan: blocks,
        changedBlocks,
        schema: "text",
      });
      if (!result.ok) {
        const { error } = result;
        if (error.code === "block_conflict") return failed(error);
        if (isFinal(error)) return failed(error);
        // Both together exceed a limit that applies to blocks, but not to text.
        return joined === null
          ? failed({ code: "block_conflict", blocks: blocks.blocks })
          : rewrite(joined);
      }
      ({ change, merged } = result);
      after = readPage([...current.updates, change.update]);
    }

    let next: string;
    if (joined !== null && isTextOf(joined, after)) next = joined;
    // What is left of a change can mean something else than the whole, such as half of a fence.
    else if (joined !== null && isPart) return rewrite(joined);
    else next = writeText(currentText, after);
    if (next === currentText && !change) {
      return { ok: true, change, text: next, merged };
    }
    const result = storeText(current, change, next);
    return result.ok ? { ...result, text: next, merged } : result;
  });
}

function readPage(updates: Uint8Array[]): Page {
  return readState(loadDoc(updates), FORMAT_VERSION).page;
}

function joinText(
  current: string,
  ours: Hunk[],
  theirs: Hunk[],
  text: string,
): string | null {
  const hunks = rebase(ours, theirs);
  return hunks && apply(current, hunks, text);
}

export interface FindBaseInput {
  /** The oldest revision its author can have read. */
  oldest: DescriptionSource;
  /** Every change since then, one per revision. */
  changes: Uint8Array[];
  text: string;
}
export type FindBaseResult =
  /** How many of the changes the base has. */
  { ok: true; changes: number } | Failure<StateFailure>;

/** Revisions that are looked at, at most. */
const MAX_CANDIDATES = 20;
/** Of them in one step, which narrows the search to the two around the best one. */
const STEP = 6;
/** For one changed part of the text. Beyond this it counts as replaced. */
const MAX_DISTANCE = 100;
/** More than any text has characters. */
const MISSING = 2 ** 20;

/**
 * The revision from which the text differs the least, for an author who does not say what was read. Of two equally
 * close ones the older is taken: then the difference between both is kept or a conflict, and never undone.
 */
export function findDescriptionBase({
  oldest,
  changes,
  text,
}: FindBaseInput): FindBaseResult {
  return guarded((): FindBaseResult => {
    const { stored } = toStored(oldest);
    const target = withLineFeeds(text);
    const known = new Map<number, { text: string; distance: number }>();
    const look = (at: number) => {
      if (known.has(at) || known.size >= MAX_CANDIDATES) return;
      const updates = [...stored.updates, ...changes.slice(0, at)];
      const candidate = withLineFeeds(readDescription(updates).text);
      // What the candidate has and the text has not would be undone, so any of that is worse than what is new.
      const distance = diffText(candidate, target, MAX_DISTANCE).reduce(
        (sum, { from, to, start, end }) =>
          sum + (to - from) * MISSING + end - start,
        0,
      );
      known.set(at, { text: candidate, distance });
    };
    let [low, high] = [0, changes.length];
    let best = 0;
    for (;;) {
      const size = known.size;
      for (let n = 0; n < STEP; n++) {
        look(low + Math.round(((high - low) * n) / (STEP - 1)));
      }
      const places = [...known.keys()].toSorted((a, b) => a - b);
      best = places.reduce((a, b) =>
        known.get(b)!.distance < known.get(a)!.distance ? b : a,
      );
      if (known.get(best)!.distance === 0) break;
      const index = places.indexOf(best);
      [low, high] = [places[index - 1] ?? best, places[index + 1] ?? best];
      if (known.size > size) continue;
      // The search ended early. The base may be older than the best, and a base that is too new undoes changes.
      if (best - low > 1) best = low;
      break;
    }
    const { text: found } = known.get(best)!;
    // The newest one with that text has the least to be merged.
    for (const [at, it] of known)
      if (it.text === found) best = Math.max(best, at);
    return { ok: true, changes: best };
  });
}

const withLineFeeds = (text: string) => text.replace(/\r\n?/g, "\n");
