/** Lets the blocks of a page show other files, as a Yjs change that touches nothing but their attributes. */

import { NODES } from "../format/schema";
import { FORMAT_VERSION, type UnknownNode } from "../format/types";
import type { Plan } from "./prepare";
import { repairIds } from "./repair";
import {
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
import { itemKey, readState } from "./state";
import { fileAttribute, keyOf, listTargets, type Target } from "./targets";
import { setAttribute, type Footprint } from "./update";

export interface RelinkInput {
  base: Source;
  /** The id of each file that is replaced, in lower case, with the one that takes its place. */
  files: [from: string, to: string][];
}

export type RelinkResult =
  | {
      ok: true;
      /** The page of the base as JSON. */
      page: string;
      /** For a base in format 0 its Yjs state, which has to be stored too. */
      converted: Uint8Array | null;
      /** `null` if the page shows none of the files. */
      change: WrittenChange | null;
      /** For `mergeWrite` if the page has a newer revision. */
      plan: Plan | null;
      newTargets: Target[];
    }
  | Failure<{ code: "newer_format" } | StateFailure | LimitFailure>;

export function relinkFiles({ base, files }: RelinkInput): RelinkResult {
  return guarded((): RelinkResult => {
    const { doc, format, converted } = openSource(base);
    if (format > FORMAT_VERSION) return failed({ code: "newer_format" });
    const replaced = new Map(files);
    const updates = recordUpdates(doc);
    // One transaction, so that Yjs reports one change.
    const work = doc.transact(() => {
      const { page, types, items } = readState(doc, format);
      const repaired = repairIds({ page, types, items });
      const json = JSON.stringify(page);
      const footprint: Footprint = { touched: [], removed: [], attributes: [] };
      const visit = (node: UnknownNode, around: string | null) => {
        // The inside of an unknown block is only known as a whole.
        if (!NODES.has(node.type)) return;
        const block = (node.attrs?.id as string | undefined) ?? around;
        const name = fileAttribute(node);
        const value =
          name && replaced.get(String(node.attrs![name]).toLowerCase());
        if (name && value) {
          const element = types.get(node)!;
          const item = itemKey(element);
          setAttribute(element, name, value);
          footprint.touched.push({ item, block });
          footprint.attributes.push({ item, name, value });
        }
        for (const child of (node.content ?? []) as UnknownNode[]) {
          visit(child, block);
        }
      };
      for (const node of (page.content ?? []) as UnknownNode[]) {
        visit(node, null);
      }
      return { json, repaired, footprint, before: page };
    });
    const { json, repaired, footprint, before } = work;
    const answer = { ok: true as const, page: json, converted };
    if (footprint.attributes.length === 0) {
      return { ...answer, change: null, plan: null, newTargets: [] };
    }
    const changed = footprint.touched.flatMap(({ block }) => block ?? []);
    const stored = toStoredChange(
      doc,
      updates,
      [...repaired, ...changed],
      base,
    );
    if (!stored.ok) return stored;
    const { change } = stored;
    const after = readState(doc, format).page;
    const known = new Set(listTargets(before.content ?? []).map(keyOf));
    return {
      ...answer,
      change: { ...change, before: json, after: JSON.stringify(after) },
      plan: {
        ...footprint,
        update: change.update,
        blocks: change.blocks,
        changed,
      },
      newTargets: listTargets(after.content ?? []).filter(
        (target) => !known.has(keyOf(target)),
      ),
    };
  });
}
