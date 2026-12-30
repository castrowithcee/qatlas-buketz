import type { ArchivedReview } from "@/lib/export/page-format";
import { maxFileBytes } from "@/lib/files";
import { MARKDOWN_FILE_MAX_BYTES, normalizeFileName } from "@/lib/files/rules";
import { analyzeDocuments, ConversionError } from "@/lib/pages/collab";
import { checkContent, titleFromName } from "@/lib/pages/rules";
import { MAX_ENTRY_BYTES } from "@/lib/reader/protocol";
import { listEntries, withContent, type StoredContent } from "../archive";
import type { AnalyzedDocument, AnalyzeInput, ContentError } from "./analyze";
import type { SourceField } from "./fields";
import type { ArchivedSymbol } from "./symbol";
import { readPageArchive } from "./archive";
import {
  buildCollection,
  type CollectionPage,
  type CollectionResult,
} from "./collection";
import { selectContents, unpackEntries } from "./contents";
import { HAS_ORIGINS_SQL, type SkippedEntries } from "./index";
import { PageImportFailure, whileCurrent, type PageImportJob } from "./job";
import {
  MAX_IMPORT_ITEMS,
  MAX_KEPT_FINDINGS,
  type PageImportKind,
} from "./rules";

/**
 * Reads what was uploaded: the tree of pages, the files beside them, and what every page would hold
 * and lack. The result does not depend on the mapping or on what is in Qatlas One.
 */

/** Of Markdown per conversion, which has a time limit. */
const DOCUMENT_BYTES = 500_000;
const DOCUMENTS = 50;
export const ITEMS = 500;

export type Item = {
  number: number;
  kind: PageImportKind;
  path: string;
  parent: number | null;
  contentPath: string | null;
  sha256: string | null;
  title: string;
  /** Only of a page in an archive that Qatlas One exported. */
  symbol?: ArchivedSymbol | null;
  /** Likewise. */
  fields?: SourceField[];
  review?: ArchivedReview | null;
} & Partial<Pick<AnalyzedDocument, "labels" | "error" | "links" | "notes">>;
type Collection = Extract<CollectionResult, { ok: true }>;

/** The job of the worker for an import that is reading. It takes up what an earlier try stored. */
export async function readUpload(job: PageImportJob): Promise<void> {
  const contents = await selectContents(job);
  if (!contents) return;
  const archive = contents.get(null);
  const listed = archive && (await listEntries(archive));
  if (listed && (await readPageArchive(job, archive, listed, contents))) return;
  const entries =
    listed ??
    [...contents].map(([path, { size }]) => ({
      path: path!,
      size,
      directory: false,
    }));
  // null: nothing from this source is in the place. An archive often has a folder around everything.
  const known = await whileCurrent(job, async (client, place) => {
    const { rows } = await client.query<{ stripsRoot: boolean }>(
      `SELECT s.strips_root AS "stripsRoot" FROM page_import_source s
        WHERE s.place_id = $1 AND s.source = $2 AND ${HAS_ORIGINS_SQL}`,
      [place.placeId, place.source],
    );
    return { stripsRoot: rows[0]?.stripsRoot ?? null };
  });
  if (!known) return;
  const collection = buildCollection(entries, {
    stripRoot: known.stripsRoot ?? archive !== undefined,
  });
  if (!collection.ok) throw new PageImportFailure("unsafe_path");
  const { pages, files, strippedRoot } = collection;
  if (pages.length === 0) throw new PageImportFailure("no_markdown");
  if (pages.length + files.length > MAX_IMPORT_ITEMS) {
    throw new PageImportFailure("too_many_entries");
  }
  // Contents keep the path they were uploaded with.
  const uploadedAs = (path: string) =>
    strippedRoot === null ? path : `${strippedRoot}/${path}`;
  if (listed) {
    const paths = [
      ...pages.flatMap(({ source }) => source ?? []),
      ...files.map(({ path }) => path),
    ];
    const isCurrent = await unpackEntries(
      job,
      archive,
      listed,
      paths.map(uploadedAs),
      contents,
    );
    if (!isCurrent) return;
  }
  const contentOf = (path: string) => ({
    path: uploadedAs(path),
    content: contents.get(uploadedAs(path)),
  });
  if (!(await readPages(job, collection, contentOf))) return;
  if (!(await readFiles(job, collection, contentOf))) return;
  await finish(job, collection, known.stripsRoot);
}

type ContentOf = (path: string) => {
  path: string;
  content: StoredContent | undefined;
};

/** The text of a Markdown file, or why it is none for a page. */
export async function readMarkdown(
  content: StoredContent | undefined,
): Promise<string | ContentError> {
  if (!content || content.size > MARKDOWN_FILE_MAX_BYTES) {
    return { code: "markdown_too_large", limit: MARKDOWN_FILE_MAX_BYTES };
  }
  const bytes = await withContent(content, async (stream) => {
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  });
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return checkContent(text) === "ok" ? text : { code: "not_storable" };
  } catch {
    return { code: "not_utf8" };
  }
}

/** One document that brings the conversion down says nothing about the others. */
async function analyze(input: AnalyzeInput): Promise<AnalyzedDocument[]> {
  try {
    return await analyzeDocuments(input);
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    if (error.code === "conversion_busy") throw error;
    const { documents, ...rest } = input;
    const [first] = documents;
    if (documents.length === 1) {
      return [unreadable(input.pages[first!.page]!, { code: error.code })];
    }
    const results: AnalyzedDocument[] = [];
    for (const document of documents) {
      results.push(...(await analyze({ ...rest, documents: [document] })));
    }
    return results;
  }
}

const unreadable = (
  { name }: CollectionPage,
  error: ContentError | null,
): AnalyzedDocument => ({
  title: titleFromName(name),
  labels: null,
  error,
  links: null,
  notes: null,
});

async function readPages(
  job: PageImportJob,
  { pages, files }: Collection,
  contentOf: ContentOf,
): Promise<boolean> {
  const numbers = new Map(pages.map(({ origin }, i) => [origin, i + 1]));
  const itemOf = (at: number, read: AnalyzedDocument): Item => {
    const { origin, parent, source } = pages[at]!;
    const from = source === null ? null : contentOf(source);
    return {
      number: at + 1,
      kind: "page",
      path: origin,
      parent: parent === null ? null : numbers.get(parent)!,
      contentPath: from?.path ?? null,
      sha256: from?.content?.sha256 ?? null,
      ...read,
    };
  };
  let items: Item[] = [];
  let documents: AnalyzeInput["documents"] = [];
  let bytes = 0;
  const flush = async () => {
    if (documents.length > 0) {
      const read = await analyze({ pages, files, documents });
      items.push(...documents.map(({ page }, i) => itemOf(page, read[i]!)));
    }
    const isStored = await storeItems(job, items);
    items = [];
    documents = [];
    bytes = 0;
    return isStored;
  };
  for (const [at, page] of pages.entries()) {
    const text =
      page.source === null
        ? null
        : await readMarkdown(contentOf(page.source).content);
    if (typeof text === "string") {
      if (documents.length > 0 && bytes + text.length > DOCUMENT_BYTES) {
        if (!(await flush())) return false;
      }
      documents.push({ page: at, text });
      bytes += text.length;
    } else items.push(itemOf(at, unreadable(page, text)));
    if (documents.length >= DOCUMENTS || items.length >= ITEMS) {
      if (!(await flush())) return false;
    }
  }
  return flush();
}

async function readFiles(
  job: PageImportJob,
  { pages, files }: Collection,
  contentOf: ContentOf,
): Promise<boolean> {
  const maxBytes = maxFileBytes();
  const paths = [
    ...files.map(({ path }) => ({ kind: "file" as const, path })),
    ...pages.flatMap(({ source }) =>
      source === null ? [] : { kind: "original" as const, path: source },
    ),
  ];
  const items = paths.map(({ kind, path }, i): Item => {
    const { path: contentPath, content } = contentOf(path);
    const written = path.slice(path.lastIndexOf("/") + 1);
    const name = normalizeFileName(written);
    const error =
      name === null
        ? { code: "invalid_name" }
        : !content || content.size > maxBytes
          ? {
              code: "file_too_large",
              // Without a content it was too large for the reader.
              limit: content ? maxBytes : Math.min(maxBytes, MAX_ENTRY_BYTES),
            }
          : null;
    return {
      number: pages.length + i + 1,
      kind,
      path,
      parent: null,
      contentPath,
      sha256: content?.sha256 ?? null,
      title: name ?? written,
      error,
    };
  });
  for (let at = 0; at < items.length; at += ITEMS) {
    if (!(await storeItems(job, items.slice(at, at + ITEMS)))) return false;
  }
  return true;
}

export async function storeItems(
  job: PageImportJob,
  items: Item[],
): Promise<boolean> {
  const isCurrent = await whileCurrent(job, async (client) => {
    // An earlier try may have been here, for the same upload.
    await client.query(
      `INSERT INTO page_import_item
         (import_id, workspace_id, number, kind, path, parent_number, content_path, sha256, title,
          source_type, source_labels, error, links, notes, symbol, source_fields, review)
       SELECT i.id, i.workspace_id, r.number, r.kind, r.path, r.parent, r."contentPath", r.sha256,
              r.title, r.labels->>0, NULLIF(r.labels, 'null'), NULLIF(r.error, 'null'), NULLIF(r.links, 'null'),
              NULLIF(r.notes, 'null'), NULLIF(r.symbol, 'null'), r.fields, NULLIF(r.review, 'null')
         FROM page_import i,
              jsonb_to_recordset($2::jsonb)
                AS r (number integer, kind text, path text, parent integer, "contentPath" text,
                      sha256 text, title text, labels jsonb, error jsonb, links jsonb, notes jsonb,
                      symbol jsonb, fields jsonb, review jsonb)
        WHERE i.id = $1
       ON CONFLICT (import_id, number) DO UPDATE
         SET kind = excluded.kind, path = excluded.path, parent_number = excluded.parent_number,
             content_path = excluded.content_path, sha256 = excluded.sha256,
             title = excluded.title, source_type = excluded.source_type, source_labels = excluded.source_labels,
             error = excluded.error,
             links = excluded.links, notes = excluded.notes, symbol = excluded.symbol,
             source_fields = excluded.source_fields, review = excluded.review`,
      [job.importId, JSON.stringify(items)],
    );
    return true;
  });
  return isCurrent ?? false;
}

async function finish(
  job: PageImportJob,
  { pages, files, strippedRoot, skipped, duplicates }: Collection,
  knownToStrip: boolean | null,
): Promise<void> {
  const leftOut: SkippedEntries = {
    ...skipped,
    duplicates: duplicates.slice(0, MAX_KEPT_FINDINGS),
    duplicateCount: duplicates.length,
  };
  await whileCurrent(job, async (client) => {
    await client.query(
      "DELETE FROM page_import_content WHERE import_id = $1 AND path IS NULL",
      [job.importId],
    );
    await client.query(
      `UPDATE page_import
          SET status = 'read', strips_root = $2, page_count = $3, file_count = $4, skipped = $5
        WHERE id = $1`,
      [
        job.importId,
        knownToStrip ?? strippedRoot !== null,
        pages.length,
        files.length,
        JSON.stringify(leftOut),
      ],
    );
  });
}
