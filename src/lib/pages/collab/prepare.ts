/** Changed Markdown to a Yjs change, on a copy of the revision its author has read. */

import {
  applyMarkdown,
  type ChangeError,
  type PageRange,
} from "../format/apply";
import type { Change } from "../format/changes";
import type { Loss } from "../format/losses";
import type { Note } from "../format/read-context";
import {
  findInsertion,
  findSection,
  START,
  type Position,
} from "../format/sections";
import type { SchemaName } from "../format/validate";
import { closePage } from "./close-page";
import { reopenPage } from "./reopen-page";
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
import { FRAGMENT, itemKey, readState, type ReadState } from "./state";
import { keyOf, listTargets, type Target } from "./targets";
import { updatePage, type Footprint } from "./update";

export interface PrepareInput {
  base: Source;
  /** Of the whole page, of the section or of what is to be inserted. */
  markdown: string;
  /** Replaces only this section. */
  section?: string;
  /** Inserts there instead of replacing. */
  position?: Position;
  allowLoss?: Loss[] | "all";
  schema?: SchemaName;
  /**
   * The author has a share and was given the page as `closePage` makes it for these objects and the
   * address of this instance. Not together with a section or a position.
   */
  closed?: { visible: Target[]; instance: string };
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
  | Failure<ChangeError | TargetError | StateFailure | LimitFailure>;

/** The page has no such place for the change. */
export type TargetError =
  | { code: "unknown_section" | "not_between_blocks" }
  | { code: "anchor_missing"; blocks: string[] };

type Located =
  | { error: TargetError }
  | {
      error?: undefined;
      range?: PageRange;
      keepId?: string;
      touched?: Footprint["touched"][number];
    };

/** Which blocks of the page the Markdown stands for. */
function locate(
  { page, types }: ReadState,
  { section, position }: PrepareInput,
): Located {
  if (position !== undefined) {
    const found = findInsertion(page, position);
    if (found === "missing") {
      return { error: { code: "anchor_missing", blocks: [position] } };
    }
    if (found === "not_between_blocks") return { error: { code: found } };
    const { range, anchor } = found;
    // What is inserted relies on the block in front of it, `mergeWrite` refuses if that is gone.
    const touched = anchor && {
      item: itemKey(types.get(anchor)!),
      block: position,
    };
    return { range, touched };
  }
  if (section === undefined) return {};
  const range = findSection(page, section);
  if (!range) return { error: { code: "unknown_section" } };
  return { range, keepId: section === START ? undefined : section };
}

export function prepareWrite(input: PrepareInput): PrepareResult {
  return guarded((): PrepareResult => {
    const { base, markdown, allowLoss = [], schema, closed } = input;
    const { doc, format, converted } = openSource(base);
    const updates = recordUpdates(doc);
    // One transaction, so that Yjs reports one change.
    const work = doc.transact(() => {
      const state = readState(doc, format);
      const repaired = repairIds(state);
      const json = JSON.stringify(state.page);
      const before = listTargets(state.page.content ?? []);
      const at = locate(state, input);
      if (at.error) return { ok: false as const, error: at.error };
      const { range, keepId, touched } = at;
      const given = closed
        ? closePage(state.page, closed.visible, closed.instance)
        : state.page;
      const result = applyMarkdown({
        base: given,
        markdown,
        range,
        keepId,
        allowLoss,
        schema,
      });
      if (!result.ok) return result;
      const { page, hidden } = closed
        ? reopenPage(state.page, given, result.page)
        : { page: result.page, hidden: [] };
      const losses = hidden
        .filter(
          ({ id, isGone }) =>
            allowLoss !== "all" &&
            !allowLoss.some((it) => it.id === id && it.kind === "hidden") &&
            // It was named with another kind already, and that was allowed.
            !(isGone && result.losses.some((it) => it.id === id)),
        )
        .map(({ id }): Loss => ({ id, kind: "hidden" }));
      if (losses.length > 0) {
        const code = "content_would_be_lost" as const;
        const error = { code, losses, unusedAllowances: [] };
        return { ok: false as const, error };
      }
      const fragment = doc.getXmlFragment(FRAGMENT);
      const footprint = updatePage(fragment, state, page);
      if (touched) footprint.touched.push(touched);
      return { ...result, page, repaired, json, before, footprint };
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
