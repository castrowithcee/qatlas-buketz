/** Test helper: stored descriptions, and an editor that changes only the blocks. */

import { FORMAT_VERSION, type Page, type UnknownNode } from "../format/types";
import {
  descriptionState,
  mergeDescription,
  openDescription,
  prepareDescription,
  type DescriptionSource,
} from "./description";
import { FRAGMENT, loadDoc, readState } from "./state";
import { nodesIn } from "./test-page";
import { readAnyText } from "./legacy";
import { updatePage } from "./update";

export type Stored = { format: number; updates: Uint8Array[] };

export const stored = (text: string): Stored => ({
  format: FORMAT_VERSION,
  updates: [descriptionState({ taskId: "task", text })],
});

export function textOf(source: DescriptionSource): string {
  const result = openDescription(source);
  if (!result.ok) throw new Error(result.error.code);
  return result.text;
}

export const blocksOf = (source: Stored) =>
  readState(loadDoc(source.updates), 1);

/** The next revision after someone changed blocks in an editor. */
export function edit(source: Stored, change: (page: Page) => void) {
  const doc = loadDoc(source.updates);
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  const blocks: string[] = [];
  doc.transact(() => {
    const state = readState(doc, 1);
    const next = structuredClone(state.page);
    change(next);
    const { touched, removed } = updatePage(
      doc.getXmlFragment(FRAGMENT),
      state,
      next,
    );
    for (const { block } of touched) if (block) blocks.push(block);
    for (const { ids } of removed) blocks.push(...ids);
  });
  return {
    source: {
      format: FORMAT_VERSION,
      updates: [...source.updates, ...updates],
    },
    blocks,
  };
}

/** Replaces some text in the editor. */
export const retype = (source: Stored, from: string, to: string) =>
  edit(source, (page) => {
    const node = nodesIn(page).find(({ text }) => text?.includes(from));
    if (!node) throw new Error(`There is no "${from}".`);
    node.text = node.text!.replace(from, to);
  }).source;

/** New blocks, with IDs that no other page has. */
export function blocksFrom(markdown: string, seed = "new"): UnknownNode[] {
  return (readAnyText(seed, markdown, "text").page.content ??
    []) as UnknownNode[];
}

/** The next revision after someone has sent a whole text. */
export function send(base: Stored, text: string) {
  const result = prepareDescription({ base, text });
  if (!result.ok) throw new Error(result.error.code);
  const { change, plan } = result;
  const updates = change ? [change.update] : [];
  return {
    source: { ...base, updates: [...base.updates, ...updates] } as Stored,
    blocks: change?.blocks ?? [],
    plan,
  };
}

/** Two texts sent for the same base, one after the other. */
export function sendBoth(base: string, first: string, second: string) {
  const start = stored(base);
  const theirs = send(start, first);
  const { plan } = send(start, second);
  const result = mergeDescription({
    current: theirs.source,
    plan: plan!,
    changedBlocks: theirs.blocks,
  });
  if (!result.ok) return result;
  const { updates } = theirs.source;
  const next: Stored = {
    format: FORMAT_VERSION,
    updates: result.change ? [...updates, result.change.update] : updates,
  };
  return { ...result, stored: next };
}
