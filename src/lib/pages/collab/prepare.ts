/** Changed Markdown to a Yjs change, on a copy of the revision its author has read. */

import { applyMarkdown, type ChangeError } from "../format/apply";
import type { Change } from "../format/changes";
import type { Loss } from "../format/losses";
import type { Note } from "../format/read-context";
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
import { FRAGMENT, readState } from "./state";
import { keyOf, listTargets, type Target } from "./targets";
import { updatePage, type Footprint } from "./update";

export interface PrepareInput {
  base: Source;
  /** Of the whole page. */
  markdown: string;
  allowLoss?: Loss[];
}

/** Only for `mergeWrite`. */
export interface Plan extends Footprint {
  update: Uint8Array;
  blocks: string[];
  changed: string[];
}

export type PrepareResult =
  | {
      ok: true;
      /** For a base in format 0 its Yjs state. It has to be stored too, `change` builds on it. */
      converted: Uint8Array | null;
      /** To be stored if the page still has the base revision, `null` if nothing is different. */
      change: WrittenChange | null;
      /** For `mergeWrite` if the page has a newer revision, `null` like `change`. */
      plan: Plan | null;
      changes: Change[];
      losses: Loss[];
      unusedAllowances: Loss[];
      notes: Note[];
      omittedNotes: number;
      /** Objects the page did not point to before. The author has to be allowed to see them. */
      newTargets: Target[];
    }
  | Failure<ChangeError | StateFailure | LimitFailure>;

export function prepareWrite(input: PrepareInput): PrepareResult {
  return guarded((): PrepareResult => {
    const { base, markdown, allowLoss } = input;
    const { doc, format, converted } = openSource(base);
    const updates = recordUpdates(doc);
    // One transaction, so that Yjs reports one change.
    const work = doc.transact(() => {
      const state = readState(doc, format);
      const repaired = repairIds(state);
      const json = JSON.stringify(state.page);
      const before = listTargets(state.page.content ?? []);
      const result = applyMarkdown({ base: state.page, markdown, allowLoss });
      if (!result.ok) return result;
      const fragment = doc.getXmlFragment(FRAGMENT);
      const footprint = updatePage(fragment, state, result.page);
      return { ...result, repaired, json, before, footprint };
    });
    if (!work.ok) {
      const { error } = work;
      return failed(
        blockLimit("issues" in error ? error.issues : [error]) ?? error,
      );
    }

    const { page, repaired, json, before, footprint, ...result } = work;
    const known = new Set(before.map(keyOf));
    const answer = {
      ...result,
      converted,
      newTargets: listTargets(page.content ?? []).filter(
        (target) => !known.has(keyOf(target)),
      ),
    };
    if (updates.length === 0) return { ...answer, change: null, plan: null };

    const idsOf = (changes: Change[]) =>
      changes.flatMap(({ id }) => (id === null ? [] : [id]));
    const blocks = [...repaired, ...idsOf(result.changes)];
    const stored = toStoredChange(doc, updates, blocks, base);
    if (!stored.ok) return stored;
    const { change } = stored;
    const changed = result.changes.filter(({ change }) => change === "changed");
    return {
      ...answer,
      change: {
        ...change,
        before: json,
        after: JSON.stringify(readState(doc, format).page),
      },
      plan: {
        ...footprint,
        update: change.update,
        blocks: change.blocks,
        changed: idsOf(changed),
      },
    };
  });
}
