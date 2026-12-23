/**
 * Joins a prepared change with a revision that is newer than the one it was made for. This is the part that runs under
 * the lock of the page.
 */

import { isDeepStrictEqual } from "node:util";
import * as Y from "yjs";
import { FORMAT_VERSION } from "../format/types";
import { checkPage, type Issue, type SchemaName } from "../format/validate";
import type { Plan } from "./prepare";
import { repairIds } from "./repair";
import {
  blockLimit,
  failed,
  guarded,
  openSource,
  recordUpdates,
  toStoredChange,
  type Failure,
  type LimitFailure,
  type Source,
  type StateFailure,
  type WrittenChange,
} from "./source";
import { digestOf, readState, StateError, type ReadState } from "./state";
import { setAttribute } from "./update";

export interface MergeInput {
  /** The revision that is stored now. */
  current: Source;
  plan: Plan;
  /** `blocks` of every change since the base. */
  changedBlocks: string[];
  schema?: SchemaName;
}

export type MergeResult =
  | {
      ok: true;
      change: WrittenChange;
      /** Blocks whose own text or attributes both have changed. */
      merged: string[];
    }
  | Failure<
      /** The author has to read again. Nothing is stored. */
      | { code: "block_conflict"; blocks: string[] }
      | { code: "newer_format" }
      /** Only both changes together break a limit of the format. */
      | { code: "invalid_result"; issues: Issue[] }
      | StateFailure
      | LimitFailure
    >;

const LIMITS = ["too_deep", "paragraph_too_complex", "data_too_deep"];

export function mergeWrite(input: MergeInput): MergeResult {
  return guarded((): MergeResult => {
    const { current, plan } = input;
    const theirs = new Set(input.changedBlocks);
    const { doc, format } = openSource(current);
    if (format > FORMAT_VERSION) return failed({ code: "newer_format" });
    const updates = recordUpdates(doc);

    const work = doc.transact(() => {
      const before = readState(doc, format);
      const repaired = repairIds(before);
      const conflicts = findConflicts(before, plan, theirs);
      if (conflicts) return { conflicts };
      const json = JSON.stringify(before.page);
      Y.applyUpdate(doc, plan.update);
      if (doc.store.pendingStructs || doc.store.pendingDs) {
        throw new StateError();
      }
      // Yjs would let chance decide between two values of one attribute. The later write is this one.
      for (const { item, name, value } of plan.attributes) {
        const element = before.items.get(item)!.type as Y.XmlElement;
        if (!isDeepStrictEqual(element.getAttribute(name), value)) {
          setAttribute(element, name, value);
        }
      }
      const after = readState(doc, format);
      repaired.push(...repairIds(after));
      return { page: after.page, repaired, json };
    });
    if (work.conflicts) {
      return failed({ code: "block_conflict", blocks: work.conflicts });
    }

    const check = checkPage(work.page, input.schema);
    if (!check.ok) {
      const { issues } = check;
      const limit = blockLimit(issues);
      if (limit) return failed(limit);
      if (issues.some(({ code }) => LIMITS.includes(code))) {
        return failed({ code: "invalid_result", issues });
      }
      // Each change alone was fine, such as when both together take every item out of a list.
      const blocks = issues.flatMap(({ blockId }) => blockId ?? []);
      return failed({ code: "block_conflict", blocks: [...new Set(blocks)] });
    }
    const blocks = [...work.repaired, ...plan.blocks];
    const stored = toStoredChange(doc, updates, blocks, current);
    if (!stored.ok) return stored;
    const merged = plan.changed.filter((id) => theirs.has(id));
    const change = {
      ...stored.change,
      before: work.json,
      after: JSON.stringify(work.page),
    };
    return { ok: true, change, merged };
  });
}

/** Blocks for which one of both changes would be lost, `null` if there are none. */
function findConflicts(
  { items }: ReadState,
  plan: Plan,
  theirs: Set<string>,
): string[] | null {
  let found = false;
  const blocks = new Set<string>();
  const add = (ids: (string | null)[]) => {
    found = true;
    for (const id of ids) if (id !== null) blocks.add(id);
  };
  for (const { item, block } of plan.touched) {
    if (!items.has(item)) add([block]);
  }
  for (const { item, block, ids, digest, isInline } of plan.removed) {
    const node = items.get(item)?.node;
    if (!node && isInline) continue;
    const changed = ids.filter((id) => theirs.has(id));
    if (!node || changed.length > 0 || digestOf(node) !== digest) {
      add([block, ...changed]);
    }
  }
  return found ? [...blocks] : null;
}
