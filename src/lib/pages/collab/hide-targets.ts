/** A page for a reader who must not learn which objects it points to that they do not see. */

import { isObject, NODES, showsBase } from "../format/schema";
import { HIDDEN_TARGET, type Page } from "../format/types";
import type { TitleKind } from "../format/write-inline";
import { keyOf, type VisibleTarget } from "./targets";

export interface HideTargetsInput {
  /** From `openPage`. */
  page: Uint8Array;
  /** The objects that the reader sees. Every other target is hidden, whatever the reason. */
  visible: VisibleTarget[];
}

/**
 * The page as JSON in UTF-8 with `HIDDEN_TARGET` in the place of those ids. Unknown blocks stay as they are with all
 * that stands in them, and so do texts and addresses.
 */
export function hideTargets({
  page,
  visible,
}: HideTargetsInput): Uint8Array<ArrayBuffer> {
  const value = JSON.parse(new TextDecoder().decode(page)) as Page;
  hideIn(value, visible);
  return new TextEncoder().encode(JSON.stringify(value));
}

/** The same in the page itself. */
export function hideIn(value: Page, visible: VisibleTarget[]): void {
  const known = new Map(visible.map((it) => [keyOf(it), it]));
  const shown = (kind: unknown, id: unknown) =>
    known.has(keyOf({ kind: kind as TitleKind, id: id as string }))
      ? id
      : HIDDEN_TARGET;
  const stack: unknown[] = [...(value.content ?? [])];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    if (isObject(node.attrs)) {
      const { attrs } = node;
      if (node.type === "mention") {
        attrs.account = shown("account", attrs.account);
      } else if (node.type === "image" || node.type === "file") {
        attrs.file = shown("file", attrs.file);
      } else if (showsBase(node.type)) {
        attrs.base = shown("base", attrs.base);
        // To who sees the base these ids tell nothing, also of what they do not see.
        for (const name of ["view", "form", "field", "entry"]) {
          if (attrs[name] !== undefined && attrs.base === HIDDEN_TARGET) {
            attrs[name] = HIDDEN_TARGET;
          }
        }
      } else if (node.type === "app") {
        const seen = known.get(keyOf({ kind: "app", id: attrs.app as string }));
        attrs.app = shown("app", attrs.app);
        // Whoever uses an app must not learn of a page of it that is not for them.
        if (
          attrs.start !== undefined &&
          !seen?.pages?.includes(attrs.start as string)
        ) {
          attrs.start = HIDDEN_TARGET;
        }
      } else if (node.type === "board") {
        attrs.board = shown("board", attrs.board);
      } else if (
        (node.type === "reference" || node.type === "bookmark") &&
        attrs.target !== undefined
      ) {
        attrs.target = shown(attrs.kind, attrs.target);
      }
    }
    if (Array.isArray(node.content)) stack.push(...node.content);
  }
}
