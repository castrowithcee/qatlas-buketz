/** Stored revisions of a page, and what is wrong with one that cannot be used. */

import * as Y from "yjs";
import { MAX_BLOCKS } from "../format/limits";
import { FORMAT_VERSION } from "../format/types";
import { legacyState } from "./legacy";
import { loadDoc, StateError } from "./state";

/** Of the encoded Yjs state. */
export const MAX_STATE_BYTES = 4_000_000;

/** One revision of a page as it is stored. */
export type Source =
  | { format: 0; pageId: string; markdown: string }
  /** The last checkpoint and every change after it, up to this revision. */
  | { format: number; updates: Uint8Array[] };

export type Failure<E> = { ok: false; error: E };
/** The stored bytes are no page. */
export type StateFailure = { code: "invalid_state" };
export type LimitFailure = {
  code: "page_too_large";
  /** What there is too much of. */
  of: "blocks" | "state";
  limit: number;
};

export const failed = <E>(error: E): Failure<E> => ({ ok: false, error });

/** Runs `work`, with stored bytes that are no page as an expected failure. */
export function guarded<R>(work: () => R): R | Failure<StateFailure> {
  try {
    return work();
  } catch (error) {
    if (error instanceof StateError) return failed({ code: "invalid_state" });
    throw error;
  }
}

/** `converted` is the state of a page in format 0, which is stored nowhere yet. */
export function openSource(source: Source) {
  const converted =
    "updates" in source ? null : legacyState(source.pageId, source.markdown);
  return {
    doc: loadDoc("updates" in source ? source.updates : [converted!]),
    // Every older format is part of this one.
    format: Math.max(source.format, FORMAT_VERSION),
    converted,
  };
}

/** Collects what changes in the document from now on. */
export function recordUpdates(doc: Y.Doc): Uint8Array[] {
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  return updates;
}

/** What is stored when a change is accepted. */
export interface StoredChange {
  /** The Yjs change against the state it was made for. */
  update: Uint8Array;
  /** The whole state after it, for a checkpoint. */
  state: Uint8Array;
  /** IDs of all blocks the change added, changed, moved, converted or removed, and of those with a repaired ID. */
  blocks: string[];
}

/** A change with the pages around it, as JSON like that of `openPage`, for the versions. */
export interface WrittenChange extends StoredChange {
  before: string;
  after: string;
}

export function toStoredChange(
  doc: Y.Doc,
  updates: Uint8Array[],
  blocks: string[],
  before: Source,
): { ok: true; change: StoredChange } | Failure<LimitFailure> {
  const state = Y.encodeStateAsUpdate(doc);
  // A page that is too large already may still become smaller.
  if (
    state.length > MAX_STATE_BYTES &&
    state.length > Y.encodeStateAsUpdate(openSource(before).doc).length
  ) {
    const limit = MAX_STATE_BYTES;
    return failed({ code: "page_too_large", of: "state", limit });
  }
  const update = updates.length === 1 ? updates[0]! : Y.mergeUpdates(updates);
  return {
    ok: true,
    change: { update, state, blocks: [...new Set(blocks)] },
  };
}

/** The same answer wherever a page turns out to have too many blocks. */
export function blockLimit(
  issues: { code: string }[],
): LimitFailure | undefined {
  return issues.some(({ code }) => code === "too_many_blocks")
    ? { code: "page_too_large", of: "blocks", limit: MAX_BLOCKS }
    : undefined;
}
