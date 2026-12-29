/**
 * What the Markdown files of a collection will be as pages, before there are any. Runs in the
 * conversion process, which hostile text may keep busy. Without database access.
 */

import { prepareWrite } from "@/lib/pages/collab/prepare";
import type { Note } from "@/lib/pages/format/read-context";
import { FORMAT_VERSION } from "@/lib/pages/format/types";
import type { ObjectKind } from "@/lib/pages/format/write-inline";
import { titleFromName } from "@/lib/pages/rules";
import type { CollectionFile, CollectionPage } from "./collection";
import { readDocument } from "./document";
import { rewriteLinks, type Finding } from "./links";
import { MAX_KEPT_FINDINGS, sourceLabelNames } from "./rules";
import { buildTargetIndex } from "./targets";

/** Why a content cannot be taken over. The line is that of the file. */
export interface ContentError {
  code: string;
  line?: number;
  limit?: number;
}

export interface OpenLink {
  /** Of the file. In an archive of pages, the number of the block at the top level. */
  line: number;
  /** As written, shortened. In an archive of pages the title, empty when there is none. */
  text: string;
  kind: Finding["kind"] | ObjectKind;
  /** outside: it lies outside of the archive of pages. */
  reason: "dead" | "ambiguous" | "outside";
}

/** What a link points at, once per page with its first place. */
export interface LinkTarget {
  /** page:<origin>, file:<path> or issue:<key>. */
  key: string;
  line: number;
  text: string;
  count: number;
}

export interface PageLinks {
  /** Pages and files of the collection, and issues, whose tasks may come and go. */
  targets: LinkTarget[];
  /** The first links without a target in the collection. */
  open: OpenLink[];
  /** The number of all of those. */
  openCount: number;
  /** Of those, the ones whose target was hidden from whoever made the archive of pages. */
  hidden?: number;
}

export interface PageNotes {
  /**
   * Those of the conversion, and shown_as_code for a whole text that could not be made safe. In an
   * archive of pages only unknown_block.
   */
  items: {
    code: Note["code"] | "shown_as_code" | "unknown_block";
    line: number;
    value?: string;
  }[];
  omitted: number;
}

export interface AnalyzedDocument {
  title: string;
  labels: string[] | null;
  error: ContentError | null;
  links: PageLinks | null;
  notes: PageNotes | null;
}

export interface AnalyzeInput {
  pages: CollectionPage[];
  files: CollectionFile[];
  /** page: its place in pages. */
  documents: { page: number; text: string }[];
}

/** Stands for the ids that pages and files get later. */
const PLACEHOLDER_ID = "00000000-0000-4000-8000-000000000000";
export const EMPTY_PAGE = {
  format: FORMAT_VERSION,
  updates: [Uint8Array.of(0, 0)],
};

const linesOf = (text: string) => text.split(/\r\n|\r|\n/).length;
const shorten = (text: string) => text.slice(0, 200).toWellFormed();

function summarize(
  findings: Finding[],
  lineOf: (line: number) => number,
): PageLinks {
  const targets = new Map<string, LinkTarget>();
  const open: OpenLink[] = [];
  let openCount = 0;
  for (const { kind, target, reason, ...at } of findings) {
    const place = { line: lineOf(at.line), text: shorten(at.text) };
    if (reason) {
      openCount++;
      if (open.length < MAX_KEPT_FINDINGS)
        open.push({ ...place, kind, reason });
      continue;
    }
    const key = `${kind === "image" ? "file" : kind}:${target}`;
    const known = targets.get(key);
    if (known) known.count++;
    else targets.set(key, { key, ...place, count: 1 });
  }
  return { targets: [...targets.values()], open, openCount };
}

export function analyzeDocuments({
  pages,
  files,
  documents,
}: AnalyzeInput): AnalyzedDocument[] {
  const index = buildTargetIndex({ pages, files });
  const ids = {
    pages: new Map(pages.map(({ origin }) => [origin, PLACEHOLDER_ID])),
    files: new Map(files.map(({ path }) => [path, PLACEHOLDER_ID])),
    issues: new Map<string, string>(),
  };
  return documents.map(({ page: at, text }) => {
    const page = pages[at]!;
    const failed = (
      { code, line, limit }: ContentError,
      lineOf = (line: number) => line,
    ): AnalyzedDocument => ({
      title: titleFromName(page.name),
      labels: null,
      error: {
        code,
        ...(line !== undefined && { line: lineOf(line) }),
        ...(limit !== undefined && { limit }),
      },
      links: null,
      notes: null,
    });
    const read = readDocument(page, text);
    if (!read.ok) return failed(read.error);
    const { title, markdown } = read;
    const names = read.labels && sourceLabelNames(read.labels);
    // Names that no label can have say nothing, an empty list does.
    const labels = names?.length || read.labels?.length === 0 ? names : null;
    // The end stays the same, while the start gets a section or loses the title.
    const lines = linesOf(text);
    const linesIn = (made: string) => {
      const offset = lines - linesOf(made);
      return (line: number) => Math.max(1, line + offset);
    };
    const named = { title, labels };
    const rewritten = rewriteLinks(markdown, index, page.source!, ids);
    if (!rewritten.ok) {
      return { ...failed(rewritten.error, linesIn(markdown)), ...named };
    }
    // As one code block the text holds no link, whatever its targets.
    const links = summarize(
      rewritten.asCode ? [] : rewritten.findings,
      linesIn(markdown),
    );
    const lineOf = linesIn(rewritten.markdown);
    if (rewritten.markdown.trim() === "") {
      return { ...named, error: null, links, notes: null };
    }
    const converted = prepareWrite({
      base: EMPTY_PAGE,
      markdown: rewritten.markdown,
    });
    if (!converted.ok) {
      return { ...failed(converted.error, lineOf), ...named, links };
    }
    const items: PageNotes["items"] = converted.notes.map((note) => ({
      ...note,
      line: lineOf(note.line),
    }));
    if (rewritten.asCode) items.unshift({ code: "shown_as_code", line: 1 });
    return {
      ...named,
      error: null,
      links,
      notes: { items, omitted: converted.omittedNotes },
    };
  });
}
