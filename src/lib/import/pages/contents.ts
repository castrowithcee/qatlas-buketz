import { StorageLimitError } from "@/lib/db/storage-limit";
import { discardKeys, registerContents } from "@/lib/files";
import { MAX_ENTRY_BYTES } from "@/lib/reader/protocol";
import {
  readEntries,
  writeContents,
  type ArchiveEntry,
  type StoredContent,
} from "../archive";
import { normalizePath } from "./collection";
import { whileCurrent, type PageImportJob } from "./job";
import { selectUploadPlace } from "./upload";

/** The contents of an import in the storage, and how those of an archive get there. */

/** By path, null for the archive. */
export type StoredContents = Map<string | null, StoredContent>;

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
  const wanted = paths
    .map((path) => ({ ...byPath.get(path)!, path }))
    .filter(({ path, size }) => !contents.has(path) && size <= MAX_ENTRY_BYTES);
  for await (const batch of readEntries(archive, wanted)) {
    const added = batch.map(({ entry, content }) => ({
      path: entry.path,
      content,
    }));
    if (!(await storeContents(job, added, contents))) return false;
  }
  return true;
}

/** Like an upload: registered first, so that whatever is written before a crash gets removed. */
export async function storeContents(
  job: PageImportJob,
  added: { path: string; content: Uint8Array }[],
  contents: StoredContents,
): Promise<boolean> {
  const keys = await whileCurrent(job, async (client) =>
    registerContents(
      client,
      job.actor,
      await selectUploadPlace(client, job.importId),
      added.map(({ content }) => content.byteLength),
    ),
  );
  if (!keys) return false;
  const written = await writeContents(
    keys,
    added.map(({ content }) => content),
  );
  const stored = written.map((file, i) => ({ path: added[i]!.path, ...file }));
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
  }).catch(async (error: unknown) => {
    if (error instanceof StorageLimitError) await discardKeys(job.actor, keys);
    throw error;
  });
  for (const { path, ...content } of stored) contents.set(path, content);
  return isCurrent ?? false;
}
