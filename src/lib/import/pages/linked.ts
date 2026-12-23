/**
 * The Markdown files of a collection as contents of pages, once pages and files have their ids. Runs
 * in the conversion process, which hostile text may keep busy. Without database access.
 */

import type { CollectionFile, CollectionPage } from "./collection";
import { readDocument } from "./document";
import { rewriteLinks } from "./links";
import { buildTargetIndex } from "./targets";

export interface LinkInput {
  pages: Pick<CollectionPage, "origin" | "source" | "name">[];
  files: Pick<CollectionFile, "path">[];
  /** origin: of the page that gets the text. */
  documents: { origin: string; text: string }[];
  /** By the key of a link target (analyze.ts). A link to anything else stays as it is. */
  ids: ReadonlyMap<string, string>;
}

export type LinkedDocument =
  | {
      ok: true;
      /** Empty for a text that is blank. */
      markdown: string;
      /** The text stands as one code block, without any link. */
      asCode: boolean;
    }
  | { ok: false };

export function linkDocuments({
  pages,
  files,
  documents,
  ids,
}: LinkInput): LinkedDocument[] {
  const index = buildTargetIndex({ pages, files });
  const idsOf = (kind: "page" | "file" | "issue") =>
    new Map(
      [...ids].flatMap(([key, id]) =>
        key.startsWith(`${kind}:`) ? [[key.slice(kind.length + 1), id]] : [],
      ),
    );
  const known = {
    pages: idsOf("page"),
    files: idsOf("file"),
    issues: idsOf("issue"),
  };
  const byOrigin = new Map(pages.map((page) => [page.origin, page]));
  return documents.map(({ origin, text }) => {
    const page = byOrigin.get(origin)!;
    const read = readDocument(page, text);
    if (!read.ok) return { ok: false };
    const linked = rewriteLinks(read.markdown, index, page.source!, known);
    if (!linked.ok) return { ok: false };
    const { markdown, asCode } = linked;
    return { ok: true, markdown: markdown.trim() && markdown, asCode };
  });
}
