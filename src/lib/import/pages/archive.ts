import {
  PAGE_ARCHIVE_FORMAT,
  PAGE_ARCHIVE_MANIFEST,
  type PageArchiveManifest,
} from "@/lib/export/page-format";
import { maxFileBytes } from "@/lib/files";
import { normalizeFileName } from "@/lib/files/rules";
import { ConversionError, readArchivePages } from "@/lib/pages/collab";
import { normalizePageTitle } from "@/lib/pages/rules";
import { MAX_ENTRY_BYTES } from "@/lib/reader/protocol";
import { SYMBOL_IMAGE_MAX_BYTES } from "@/lib/symbols/rules";
import { readEntries, type ArchiveEntry, type StoredContent } from "../archive";
import type { ContentError } from "./analyze";
import { checkEntries, objectsOf, readManifest } from "./archive-manifest";
import type { ArchivePage, ArchivePagesInput } from "./archive-page";
import { failedPage } from "./archive-targets";
import { normalizePath } from "./collection";
import { storeContents, unpackEntries, type StoredContents } from "./contents";
import { PageImportFailure, whileCurrent, type PageImportJob } from "./job";
import { ITEMS, storeItems, type Item } from "./read";
import { MAX_IMPORT_ITEMS, sourceLabelNames } from "./rules";

/**
 * Reads an archive of pages (src/lib/export/page-format.ts). Its pages and files become entries like
 * those of a collection of Markdown files, so that the preview and the execution are the same.
 *
 * Their path is the origin of the archive, and the source of all of them is the format. So a page is
 * found again whether it was exported alone, with its subpages or with its teamspace.
 */

const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
/** Far more than a page as large as it can be takes as JSON. */
const MAX_CONTENT_BYTES = 16 * 1024 * 1024;
/** Of contents per conversion, which has a time limit. */
const DOCUMENT_BYTES = 1_000_000;
const DOCUMENTS = 50;

/** False when it is no such archive. Otherwise it was read, or the import no longer waits for this. */
export async function readPageArchive(
  job: PageImportJob,
  archive: StoredContent,
  entries: readonly ArchiveEntry[],
  contents: StoredContents,
): Promise<boolean> {
  const manifest = await findManifest(archive, entries);
  if (!manifest) return false;
  const error = checkEntries(manifest, entries);
  if (error) throw new PageImportFailure(error);
  if (manifest.pages.length + manifest.files.length > MAX_IMPORT_ITEMS) {
    throw new PageImportFailure("too_many_entries");
  }
  const byPath = new Map(
    entries
      .filter(({ directory }) => !directory)
      .map((entry) => [normalizePath(entry.path)!, entry]),
  );
  if (await readPages(job, archive, manifest, byPath, contents)) {
    if (await readFiles(job, archive, manifest, byPath, contents)) {
      await finish(job, manifest);
    }
  }
  return true;
}

async function findManifest(
  archive: StoredContent,
  entries: readonly ArchiveEntry[],
): Promise<PageArchiveManifest | null> {
  const entry = entries.find(({ path }) => path === PAGE_ARCHIVE_MANIFEST);
  if (!entry || entry.size > MAX_MANIFEST_BYTES) return null;
  for await (const [read] of readEntries(archive, [entry])) {
    const result = readManifest(read!.content);
    if (result.status === "refused") throw new PageImportFailure(result.error);
    if (result.status === "ok") return result.manifest;
  }
  return null;
}

type Entries = ReadonlyMap<string, ArchiveEntry>;

/** One page that brings the conversion down says nothing about the others. */
async function convert(input: ArchivePagesInput): Promise<ArchivePage[]> {
  try {
    return await readArchivePages(input);
  } catch (error) {
    if (!(error instanceof ConversionError)) throw error;
    if (error.code === "conversion_busy") throw error;
    if (input.documents.length === 1) return [failedPage({ code: error.code })];
    const results: ArchivePage[] = [];
    for (const document of input.documents) {
      results.push(...(await convert({ ...input, documents: [document] })));
    }
    return results;
  }
}

/**
 * An archive from before pages had labels names a type, which becomes the label of that name. "Notiz" was the type
 * that nobody chose, and like in the database it is no label.
 */
function labelsOf(type: string, labels: string[] | undefined) {
  if (labels) return sourceLabelNames(labels);
  const names = type === "Notiz" ? [] : sourceLabelNames([type]);
  return names.length > 0 ? names : null;
}

async function readPages(
  job: PageImportJob,
  archive: StoredContent,
  manifest: PageArchiveManifest,
  byPath: Entries,
  contents: StoredContents,
): Promise<boolean> {
  const numbers = new Map(manifest.pages.map(({ id }, i) => [id, i + 1]));
  const itemOf = (
    {
      id,
      origin,
      parent,
      title,
      type,
      labels,
      fields,
      symbol,
      review,
    }: PageArchiveManifest["pages"][number],
    { json, ...read }: ArchivePage,
    path: string | null,
  ): Item => ({
    number: numbers.get(id)!,
    kind: "page",
    path: origin.toLowerCase(),
    parent: parent === null ? null : numbers.get(parent)!,
    contentPath: json === null ? null : path,
    sha256: json === null ? null : contents.get(path)!.sha256,
    title: normalizePageTitle(title)!,
    labels: labelsOf(type, labels),
    fields,
    symbol,
    review,
    ...read,
  });
  const failed: Item[] = [];
  const wanted: (ArchiveEntry & { page: (typeof manifest.pages)[number] })[] =
    [];
  for (const page of manifest.pages) {
    const entry = page.content === null ? null : byPath.get(page.content)!;
    if (entry && entry.size <= MAX_CONTENT_BYTES) {
      wanted.push({ ...entry, page });
    } else {
      const error = entry
        ? { code: "page_too_large", limit: MAX_CONTENT_BYTES }
        : { code: "no_content" };
      failed.push(itemOf(page, failedPage(error), null));
    }
  }
  for (let at = 0; at < failed.length; at += ITEMS) {
    if (!(await storeItems(job, failed.slice(at, at + ITEMS)))) return false;
  }

  const objects = objectsOf(manifest);
  for await (const batch of readEntries(archive, wanted)) {
    for (let at = 0; at < batch.length;) {
      let bytes = 0;
      const rest = batch.slice(at, at + DOCUMENTS).findIndex((read, i) => {
        bytes += read.content.length;
        return i > 0 && bytes > DOCUMENT_BYTES;
      });
      const part = batch.slice(at, at + (rest < 0 ? DOCUMENTS : rest));
      at += part.length;
      const pages = await convert({
        documents: part.map(({ content }) => content),
        objects,
      });
      const added = part.flatMap(({ entry: { path } }, i) => {
        const { json } = pages[i]!;
        // An earlier try may have been here, with the same result.
        return json === null || contents.has(path)
          ? []
          : { path, content: Buffer.from(json) };
      });
      if (added.length > 0 && !(await storeContents(job, added, contents))) {
        return false;
      }
      const items = part.map(({ entry }, i) =>
        itemOf(entry.page, pages[i]!, entry.path),
      );
      if (!(await storeItems(job, items))) return false;
    }
  }
  return true;
}

async function readFiles(
  job: PageImportJob,
  archive: StoredContent,
  { pages, files }: PageArchiveManifest,
  byPath: Entries,
  contents: StoredContents,
): Promise<boolean> {
  const limit = Math.min(maxFileBytes(), MAX_ENTRY_BYTES);
  const found = files.map((file) => {
    const path = file.path && normalizePath(file.path)!;
    return { ...file, path, entry: path === null ? null : byPath.get(path)! };
  });
  const paths = found.flatMap(({ path, entry, size }) =>
    entry && entry.size === size && size <= limit ? path! : [],
  );
  // One that is too large stays out, and the page comes without it.
  const images = pages.flatMap(({ symbol }) =>
    symbol?.image && byPath.get(symbol.image)!.size <= SYMBOL_IMAGE_MAX_BYTES
      ? symbol.image
      : [],
  );
  paths.push(...images);
  if (
    !(await unpackEntries(job, archive, [...byPath.values()], paths, contents))
  )
    return false;

  const items = found.map((file, i): Item => {
    const { missing, path, entry, size, sha256 } = file;
    const content = path === null ? undefined : contents.get(path);
    const error: ContentError | null = missing
      ? { code: `file_${missing}` }
      : entry!.size !== size || (content && content.sha256 !== sha256)
        ? { code: "file_differs" }
        : !content
          ? { code: "file_too_large", limit }
          : null;
    return {
      number: pages.length + i + 1,
      kind: "file",
      path: file.origin.toLowerCase(),
      parent: null,
      contentPath: path,
      sha256: content?.sha256 ?? null,
      title: normalizeFileName(file.name)!,
      error,
    };
  });
  for (let at = 0; at < items.length; at += ITEMS) {
    if (!(await storeItems(job, items.slice(at, at + ITEMS)))) return false;
  }
  return true;
}

/** What was decided for such archives before only counts for one with something that is there already. */
async function finish(
  job: PageImportJob,
  { pages, files }: PageArchiveManifest,
): Promise<void> {
  await whileCurrent(job, async (client, { placeId }) => {
    await client.query(
      "DELETE FROM page_import_content WHERE import_id = $1 AND path IS NULL",
      [job.importId],
    );
    await client.query(
      `UPDATE page_import i
          SET status = 'read', format = $3, source = $3, strips_root = false,
              keep_originals = false, page_count = $4, file_count = $5, skipped = $6,
              parent_id = s.parent_id, type_mapping = COALESCE(s.type_mapping, '[]'),
              default_type_id = s.default_type_id
         FROM (VALUES (1)) AS always
         LEFT JOIN page_import_source s
           ON s.place_id = $2 AND s.source = $3
          AND EXISTS (SELECT 1 FROM page_import_item t
                        JOIN page_import_origin o ON o.kind = t.kind AND o.path = t.path
                       WHERE t.import_id = $1 AND o.place_id = $2 AND o.source = $3)
        WHERE i.id = $1`,
      [
        job.importId,
        placeId,
        PAGE_ARCHIVE_FORMAT,
        pages.length,
        files.length,
        JSON.stringify({
          macos: 0,
          hidden: 0,
          system: 0,
          duplicates: [],
          duplicateCount: 0,
        }),
      ],
    );
  });
}
