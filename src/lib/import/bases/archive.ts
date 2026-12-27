import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { StorageLimitError } from "@/lib/db/storage-limit";
import {
  detectContentType,
  discardKeys,
  maxFileBytes,
  registerContents,
  SNIFFED_BYTES,
} from "@/lib/files";
import { MAX_ENTRY_BYTES } from "@/lib/reader/protocol";
import { getStorage } from "@/lib/storage";
import {
  listEntries,
  readEntries,
  writeContents,
  type ArchiveEntry,
  type StoredContent,
} from "../archive";
import type { ImportJob } from "../job";
import { normalizePath } from "../pages/collection";
import type { SourceFile } from "./format";
import { BaseImportFailure, whileCurrent } from "./job";
import { MAX_BASE_FILE_BYTES, type BaseFileGap } from "./rules";

/**
 * The ZIP of a base as its export makes it (src/lib/export/base.ts): base.json and below files/ the contents
 * of the files that it names. Read from hostile input: a path is only a name, and nothing counts that the
 * bytes do not confirm.
 */

const DOCUMENT = "base.json";
/** Of an export besides, only there to be read by somebody. */
const KNOWN = /^(?:missing\.json|tables\/.*)$/;
const FILES = "files/";
const MAX_IGNORED = 100;
/** Of an archive without any entry. */
const SMALLEST = 22;

/** By its first bytes, whatever its name says. */
export async function isArchive({
  storageKey,
  size,
}: Pick<StoredContent, "storageKey" | "size">): Promise<boolean> {
  if (size < SMALLEST) return false;
  const start = await buffer(
    await getStorage().read(storageKey, { start: 0, end: 3 }),
  );
  return ["PK\x03\x04", "PK\x05\x06"].includes(start.toString("latin1"));
}

export type OpenedArchive = {
  document: Buffer;
  /** By their path. */
  files: ReadonlyMap<string, ArchiveEntry>;
  /** Paths of what nobody knows. */
  ignored: string[];
};

/** The entries of an archive by their path. Refuses all of it for a single one that is not a plain file. */
export function sortEntries(
  entries: readonly ArchiveEntry[],
): Omit<OpenedArchive, "document"> & { document: ArchiveEntry } {
  const byPath = new Map<string, ArchiveEntry>();
  for (const entry of entries) {
    const path = normalizePath(entry.path);
    if (path === null || /\p{Cc}/u.test(path) || entry.link) {
      throw new BaseImportFailure("unsafe_path");
    }
    if (entry.directory) continue;
    if (byPath.has(path)) throw new BaseImportFailure("archive_entries");
    byPath.set(path, entry);
  }
  const document = byPath.get(DOCUMENT);
  if (!document) {
    throw new BaseImportFailure("invalid_format", {
      path: DOCUMENT,
      message: "The archive does not have it.",
    });
  }
  if (document.size > MAX_BASE_FILE_BYTES) {
    throw new BaseImportFailure("too_large", {
      path: DOCUMENT,
      message: `At most ${MAX_BASE_FILE_BYTES} bytes.`,
    });
  }
  const files = new Map([...byPath].filter(([path]) => path.startsWith(FILES)));
  const ignored = [...byPath.keys()].filter(
    (path) => path !== DOCUMENT && !files.has(path) && !KNOWN.test(path),
  );
  return {
    document,
    files,
    ignored: ignored
      .slice(0, MAX_IGNORED)
      .map((path) => path.slice(0, 100).toWellFormed()),
  };
}

export async function openArchive(
  archive: StoredContent,
): Promise<OpenedArchive> {
  const { document, ...rest } = sortEntries(await listEntries(archive));
  for await (const [read] of readEntries(archive, [document])) {
    return { ...rest, document: Buffer.from(read!.content) };
  }
  throw new Error("The archive has no document");
}

type Placed = { file: SourceFile; entry?: ArchiveEntry; gap?: BaseFileGap };

/**
 * Where the archive has the files that its document names. One that is not there only lacks its content, but
 * what the document does not name, or for several files, refuses the archive.
 */
export function placeFiles(
  files: readonly SourceFile[],
  entries: ReadonlyMap<string, ArchiveEntry>,
  limit: number,
): Placed[] {
  const named = new Set<string>();
  const placed = files.map((file): Placed => {
    if (file.path == null) return { file, gap: "missing_file" };
    const path = normalizePath(file.path);
    if (path === null) throw new BaseImportFailure("unsafe_path");
    if (named.has(path)) throw new BaseImportFailure("archive_entries");
    named.add(path);
    const entry = entries.get(path);
    if (!entry) return { file, gap: "missing_file" };
    if (file.size != null && file.size !== entry.size) {
      return { file, gap: "damaged_file" };
    }
    return entry.size > limit ? { file, gap: "large_file" } : { file, entry };
  });
  if ([...entries.keys()].some((path) => !named.has(path))) {
    throw new BaseImportFailure("archive_entries");
  }
  return placed;
}

/**
 * Puts the contents of the files into the storage, those of an earlier try aside, and tells of each file what
 * became of it. Null when the import no longer waits for this job.
 */
export async function unpackFiles(
  job: ImportJob,
  archive: StoredContent,
  { files: entries }: Pick<OpenedArchive, "files">,
  files: readonly SourceFile[],
): Promise<SourceFile[] | null> {
  const limit = Math.min(maxFileBytes(), MAX_ENTRY_BYTES);
  const placed = placeFiles(files, entries, limit);
  const stored = await whileCurrent(job, async (client) => {
    const { rows } = await client.query<{ id: string } & Content>(
      `SELECT origin_id AS id, size::float8 AS size, sha256 FROM base_import_content
        WHERE import_id = $1 AND origin_id IS NOT NULL`,
      [job.importId],
    );
    return new Map(rows.map(({ id, ...content }) => [id, content]));
  });
  if (!stored) return null;
  const wanted = placed.flatMap(({ file, entry }) =>
    entry && !stored.has(file.id) ? { ...entry, file } : [],
  );
  for await (const batch of readEntries(archive, wanted)) {
    const intact = batch.flatMap(({ entry: { file }, content }) => {
      const sha256 = createHash("sha256").update(content).digest("hex");
      return file.sha256 == null || file.sha256 === sha256
        ? { id: file.id, content }
        : [];
    });
    if (!(await storeFiles(job, intact, stored))) return null;
  }
  return placed.map(({ file, gap }) => {
    const content = stored.get(file.id);
    return content
      ? { ...file, ...content }
      : { ...file, gap: gap ?? "damaged_file" };
  });
}

type Content = { size: number; sha256: string };

/** Like an upload: registered first, so that whatever is written before a crash gets removed. */
async function storeFiles(
  job: ImportJob,
  added: { id: string; content: Uint8Array }[],
  stored: Map<string, Content>,
): Promise<boolean> {
  if (added.length === 0) return true;
  const keys = await whileCurrent(job, (client, { workspaceId, baseId }) =>
    registerContents(
      client,
      job.actor,
      {
        workspaceId,
        projectId: null,
        teamspaceId: null,
        personalId: null,
        baseId,
      },
      added.map(({ content }) => content.byteLength),
    ),
  );
  if (!keys) return false;
  const written = await writeContents(
    keys,
    added.map(({ content }) => content),
  );
  const rows = written.map((file, i) => {
    const { id, content } = added[i]!;
    // By the content alone, as with every upload.
    const contentType = detectContentType(content.subarray(0, SNIFFED_BYTES));
    return { id, contentType, ...file };
  });
  const isCurrent = await whileCurrent(job, async (client) => {
    await client.query(
      `INSERT INTO base_import_content
         (storage_key, import_id, workspace_id, size, sha256, origin_id, content_type)
       SELECT r."storageKey", i.id, i.workspace_id, r.size, r.sha256, r.id, r."contentType"
         FROM base_import i,
              jsonb_to_recordset($2::jsonb)
                AS r ("storageKey" text, size bigint, sha256 text, id text, "contentType" text)
        WHERE i.id = $1`,
      [job.importId, JSON.stringify(rows)],
    );
    // After the content, which tells the trigger that it stays.
    await client.query("DELETE FROM file_upload WHERE storage_key = ANY ($1)", [
      keys,
    ]);
    return true;
  }).catch(async (error: unknown) => {
    if (error instanceof StorageLimitError) await discardKeys(job.actor, keys);
    throw error;
  });
  for (const { id, size, sha256 } of rows) stored.set(id, { size, sha256 });
  return isCurrent ?? false;
}
