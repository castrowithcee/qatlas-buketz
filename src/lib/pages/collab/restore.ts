/** The way back to an earlier version as a Yjs change, on a copy of the revision its author has read. */

import { listChanges, type Change } from "../format/changes";
import { FORMAT_VERSION, type Page } from "../format/types";
import { checkPage, type Issue } from "../format/validate";
import { readPage, type StoredPage } from "./output";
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
import { FRAGMENT, readState } from "./state";
import { updatePage } from "./update";
import { adoptIds, itemsById, treeOf } from "./version-page";

export interface RestoreInput {
  base: Source;
  version: Source | StoredPage;
}

export type RestoreResult =
  | {
      ok: true;
      /** For a base in format 0 its Yjs state, which has to be stored too. */
      converted: Uint8Array | null;
      /** Its update has nothing in it if the page is like the version already. */
      change: WrittenChange;
      /** For `mergeWrite` if the page has a newer revision. */
      plan: Plan;
      changes: Change[];
    }
  | Failure<
      | { code: "newer_format" }
      /** The version breaks a limit or a rule of the format. */
      | { code: "invalid_result"; issues: Issue[] }
      | StateFailure
      | LimitFailure
    >;

export function prepareRestore({ base, version }: RestoreInput): RestoreResult {
  return guarded((): RestoreResult => {
    const { doc, format, converted } = openSource(base);
    const stored = readPage(version);
    if (Math.max(format, stored.formatVersion) > FORMAT_VERSION) {
      return failed({ code: "newer_format" });
    }
    const updates = recordUpdates(doc);
    // One transaction, so that Yjs reports one change.
    const work = doc.transact(() => {
      const state = readState(doc, format);
      const repaired = repairIds(state);
      const { page } = state;
      const next = "json" in version ? stored : adoptIds(stored, page);
      const check = checkPage(next);
      if (!check.ok) return check;
      const json = JSON.stringify(page);
      const footprint = updatePage(doc.getXmlFragment(FRAGMENT), state, next);
      return { ok: true as const, page, repaired, next, json, footprint };
    });
    if (!work.ok) {
      const { issues } = work;
      return failed(blockLimit(issues) ?? { code: "invalid_result", issues });
    }

    const before = treeOf(work.page);
    const changes = listChanges(before, treeOf(work.next), itemsById(before));
    const idsOf = (list: Change[]) => list.flatMap(({ id }) => id ?? []);
    const blocks = [...work.repaired, ...idsOf(changes)];
    const result = toStoredChange(doc, updates, blocks, base);
    if (!result.ok) return result;
    const { change } = result;
    const after: Page = readState(doc, format).page;
    return {
      ok: true,
      converted,
      change: { ...change, before: work.json, after: JSON.stringify(after) },
      plan: {
        ...work.footprint,
        update: change.update,
        blocks: change.blocks,
        changed: idsOf(changes.filter(({ change }) => change === "changed")),
      },
      changes,
    };
  });
}
