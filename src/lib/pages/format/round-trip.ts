/** Test helper: compares a page with what its Markdown says. */

import { canonical } from "./canonical";
import { assignBlockIds } from "./ids";
import { markdownToPage, type PageDraft } from "./read";
import type { Page, UnknownNode } from "./types";
import { checkPage, type SchemaName } from "./validate";
import { pageToMarkdown } from "./write";
import type { Titles } from "./write-inline";

/** The other blocks do not show their ID in Markdown. */
const WITH_ID = [
  "callout",
  "details",
  "columns",
  "image",
  "file",
  "base",
  "app",
  "board",
  "form",
  "button",
  "bookmark",
];

/**
 * Writes the page and reads it again. Placeholders are replaced by the block of their ID, as the caller of the reader
 * has to. `expected` is the canonical page without the IDs that Markdown does not show.
 */
export function roundTrip(
  page: Page,
  { schema, titles }: { schema?: SchemaName; titles?: Titles } = {},
) {
  const markdown = pageToMarkdown(page, titles);
  const result = markdownToPage(markdown, schema);
  if (!result.ok) throw new Error(result.error.code);

  const originals = new Map<unknown, UnknownNode>();
  const collect = (nodes: UnknownNode[] = []) => {
    for (const node of nodes) {
      originals.set(node.attrs?.id, node);
      collect(node.content as UnknownNode[]);
    }
  };
  collect(page.content as UnknownNode[]);
  for (const { id, path } of result.placeholders) {
    const parent = path
      .slice(0, -1)
      .reduce((node, key) => node[key as never], result.page as never);
    parent[path.at(-1) as never] = originals.get(id) as never;
  }

  const complete = assignBlockIds(result.page);
  return {
    markdown,
    notes: result.notes,
    check: checkPage(complete, schema),
    actual: withoutHiddenIds(result.page),
    expected: withoutHiddenIds(canonical(page)),
  };
}

function withoutHiddenIds<T extends PageDraft | Page>(page: T): T {
  const strip = (node: UnknownNode): UnknownNode => {
    const { attrs = {}, content, ...rest } = node;
    const kept = { ...attrs };
    if (!WITH_ID.includes(node.type)) delete kept.id;
    return {
      ...rest,
      ...(Object.keys(kept).length > 0 && { attrs: kept }),
      ...(content && {
        content: content.map((child) => strip(child as UnknownNode)),
      }),
    };
  };
  return strip(page as UnknownNode) as unknown as T;
}
