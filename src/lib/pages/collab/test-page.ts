/** Test helper: stored pages and what stands in them. */

import * as Y from "yjs";
import { FORMAT_VERSION, type Page, type UnknownNode } from "../format/types";
import type { MergeResult } from "./merge";
import { prepareWrite, type PrepareInput, type PrepareResult } from "./prepare";
import type { Source } from "./source";
import { createTypes, FRAGMENT, loadDoc, readState } from "./state";

export function store(content: UnknownNode[] | Page["content"]): Source {
  const doc = new Y.Doc();
  doc.getXmlFragment(FRAGMENT).insert(0, createTypes(content ?? []));
  return { format: FORMAT_VERSION, updates: [Y.encodeStateAsUpdate(doc)] };
}

/** The next revision. */
export const after = (source: Source, ...updates: Uint8Array[]): Source => ({
  format: FORMAT_VERSION,
  updates: [...(source as { updates: Uint8Array[] }).updates, ...updates],
});

export function pageOf(source: Source): Page {
  return readState(
    loadDoc((source as { updates: Uint8Array[] }).updates),
    FORMAT_VERSION,
  ).page;
}

export type Prepared = Extract<PrepareResult, { ok: true }>;
/** Prepares a write and allows what it would lose. */
export function write(input: PrepareInput): Prepared {
  let result = prepareWrite(input);
  if (!result.ok && result.error.code === "content_would_be_lost") {
    result = prepareWrite({ ...input, allowLoss: result.error.losses });
  }
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result;
}

export function merged(result: MergeResult) {
  if (!result.ok) throw new Error(JSON.stringify(result.error));
  return result;
}

export const contentOf = (node: unknown) =>
  ((node as UnknownNode).content ?? []) as UnknownNode[];

/** Every node below in document order. */
export const nodesIn = (node: unknown): UnknownNode[] =>
  contentOf(node).flatMap((child) => [child, ...nodesIn(child)]);

export const textOf = (node: unknown): string =>
  nodesIn(node)
    .map(({ text = "" }) => text)
    .join("");

export const findBlock = (page: Page, id: string) =>
  nodesIn(page).find(({ attrs }) => attrs?.id === id);
