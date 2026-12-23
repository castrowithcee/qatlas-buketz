import type { Readable } from "node:stream";
import { registerContents } from "@/lib/files";
import { listArchive, readArchiveEntries } from "@/lib/reader/client";
import {
  MAX_ENTRIES_PER_REQUEST,
  MAX_ENTRY_BYTES,
  type UnreadableReason,
} from "@/lib/reader/protocol";
import { getStorage } from "@/lib/storage";
import { normalizePath, type SourceEntry } from "./collection";
import { PageImportFailure, whileCurrent, type PageImportJob } from "./job";
import type { PageImportError } from "./rules";
import { selectUploadPlace } from "./upload";

/**
 * The contents of an import in the storage, and how those of an archive get there. Only the reader
 * service opens an archive.
 */

/** Bytes per request to the reader. They are held in memory here. */
const BATCH_BYTES = 32 * 1024 * 1024;
const WRITES = 8;

export type StoredContent = {
  storageKey: string;
  size: number;
  sha256: string;
};
/** By path, null for the archive. */
export type StoredContents = Map<string | null, StoredContent>;

const archiveError = (reason: UnreadableReason): PageImportError => {
  switch (reason) {
    case "password":
      return "archive_password";
    case "damaged":
      return "archive_damaged";
    case "too-large":
      return "archive_too_large";
    default:
      return "archive_unreadable";
  }
};

/** Opens a content for work and closes it whatever happens. */
export async function withContent<T>(
  { storageKey }: StoredContent,
  work: (content: Readable) => Promise<T>,
): Promise<T> {
  const content = await getStorage().read(storageKey);
  // Whoever reads the stream learns of an error too.
  content.on("error", () => {});
  try {
    return await work(content);
  } finally {
    content.destroy();
  }
}

/** Null when the import no longer waits for this job. */
export const selectContents = (
  job: PageImportJob,
): Promise<StoredContents | null> =>
  whileCurrent(job, async (client) => {
    const { rows } = await client.query<
      StoredContent & { path: string | null }
    >(
      `SELECT path, storage_key AS "storageKey", size::float8 AS size, sha256
         FROM page_import_content WHERE import_id = $1 ORDER BY path`,
      [job.importId],
    );
    return new Map(rows.map(({ path, ...content }) => [path, content]));
  });

export type ArchiveEntry = SourceEntry & { index: number; encrypted: boolean };

export async function listEntries(
  archive: StoredContent,
): Promise<ArchiveEntry[]> {
  const listed = await withContent(archive, (content) => listArchive(content));
  if (listed.status === "unreadable") {
    throw new PageImportFailure(archiveError(listed.reason));
  }
  return listed.entries.map((entry, index) => ({ ...entry, index }));
}

/**
 * Puts the entries of these paths into the storage as contents of the import, those that are there
 * already aside. What is too large for the reader stays out. False when the import no longer waits
 * for this job.
 */
export async function unpackEntries(
  job: PageImportJob,
  archive: StoredContent,
  entries: readonly ArchiveEntry[],
  paths: readonly string[],
  contents: StoredContents,
): Promise<boolean> {
  // The first one of a path counts, as in buildCollection.
  const byPath = new Map<string, ArchiveEntry>();
  for (const entry of entries) {
    const path = entry.directory ? null : normalizePath(entry.path);
    if (path && !byPath.has(path)) byPath.set(path, entry);
  }
  const wanted = paths.map((path) => ({ ...byPath.get(path)!, path }));
  if (wanted.some(({ encrypted }) => encrypted)) {
    throw new PageImportFailure("archive_password");
  }
  let batch: typeof wanted = [];
  let bytes = 0;
  const flush = async () => {
    if (batch.length === 0) return true;
    const read = await withContent(archive, (content) =>
      readArchiveEntries(content, batch),
    );
    if (read.status === "unreadable") {
      throw new PageImportFailure(archiveError(read.reason));
    }
    const isStored = await storeContents(
      job,
      batch.map(({ path }, i) => ({ path, content: read.contents[i]! })),
      contents,
    );
    batch = [];
    bytes = 0;
    return isStored;
  };
  for (const entry of wanted) {
    if (contents.has(entry.path) || entry.size > MAX_ENTRY_BYTES) continue;
    if (
      batch.length === MAX_ENTRIES_PER_REQUEST ||
      (batch.length > 0 && bytes + entry.size > BATCH_BYTES)
    ) {
      if (!(await flush())) return false;
    }
    batch.push(entry);
    bytes += entry.size;
  }
  return flush();
}

/** Like an upload: registered first, so that whatever is written before a crash gets removed. */
async function storeContents(
  job: PageImportJob,
  added: { path: string; content: Uint8Array }[],
  contents: StoredContents,
): Promise<boolean> {
  const keys = await whileCurrent(job, async (client) =>
    registerContents(
      client,
      job.actor,
      await selectUploadPlace(client, job.importId),
      added.length,
    ),
  );
  if (!keys) return false;
  const stored: (StoredContent & { path: string })[] = [];
  for (let at = 0; at < added.length; at += WRITES) {
    const written = added
      .slice(at, at + WRITES)
      .map(async ({ path, content }, i) => {
        const storageKey = keys[at + i]!;
        const file = await getStorage().write(
          storageKey,
          (async function* () {
            yield content;
          })(),
          content.length,
        );
        return { path, storageKey, ...file };
      });
    stored.push(...(await Promise.all(written)));
  }
  const isCurrent = await whileCurrent(job, async (client) => {
    await client.query(
      `INSERT INTO page_import_content (storage_key, import_id, workspace_id, path, size, sha256)
       SELECT r."storageKey", i.id, i.workspace_id, r.path, r.size, r.sha256
         FROM page_import i,
              jsonb_to_recordset($2::jsonb)
                AS r ("storageKey" text, path text, size bigint, sha256 text)
        WHERE i.id = $1`,
      [job.importId, JSON.stringify(stored)],
    );
    await client.query("DELETE FROM file_upload WHERE storage_key = ANY ($1)", [
      keys,
    ]);
    return true;
  });
  for (const { path, ...content } of stored) contents.set(path, content);
  return isCurrent ?? false;
}
