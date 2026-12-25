import type { Readable } from "node:stream";
import { listArchive, readArchiveEntries } from "@/lib/reader/client";
import {
  MAX_ENTRIES_PER_REQUEST,
  type UnreadableReason,
} from "@/lib/reader/protocol";
import { getStorage } from "@/lib/storage";
import type { ArchiveError } from "./archive-rules";
import type { SourceEntry } from "./pages/collection";

/**
 * Archives that were uploaded for an import, whatever it goes into, and contents in the storage. Only the
 * reader service opens an archive.
 */

/** Bytes per request to the reader. They are held in memory here. */
const BATCH_BYTES = 32 * 1024 * 1024;
const WRITES = 8;

export type StoredContent = {
  storageKey: string;
  size: number;
  sha256: string;
};

/** Ends the work on an import for good: another try would end the same way. */
export class ArchiveFailure extends Error {
  constructor(readonly code: ArchiveError) {
    super("The archive cannot be read");
    this.name = "ArchiveFailure";
  }
}

function failureOf(reason: UnreadableReason): ArchiveFailure {
  switch (reason) {
    case "password":
      return new ArchiveFailure("archive_password");
    case "damaged":
      return new ArchiveFailure("archive_damaged");
    case "too-large":
      return new ArchiveFailure("archive_too_large");
    default:
      return new ArchiveFailure("archive_unreadable");
  }
}

/** Opens a content for work and closes it whatever happens. */
export async function withContent<T>(
  { storageKey }: Pick<StoredContent, "storageKey">,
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

export type ArchiveEntry = SourceEntry & {
  index: number;
  encrypted: boolean;
  /** A symbolic link, whose content is a path. */
  link?: boolean;
};

export async function listEntries(
  archive: StoredContent,
): Promise<ArchiveEntry[]> {
  const listed = await withContent(archive, (content) => listArchive(content));
  if (listed.status === "unreadable") throw failureOf(listed.reason);
  return listed.entries.map((entry, index) => ({ ...entry, index }));
}

/**
 * The contents of entries, in batches that fit into the memory. Reads each batch when it is asked
 * for it.
 */
export async function* readEntries<T extends ArchiveEntry>(
  archive: StoredContent,
  entries: readonly T[],
): AsyncGenerator<{ entry: T; content: Uint8Array }[]> {
  if (entries.some(({ encrypted }) => encrypted)) {
    throw new ArchiveFailure("archive_password");
  }
  for (let at = 0; at < entries.length;) {
    let end = at;
    for (
      let bytes = 0;
      end < entries.length &&
      end - at < MAX_ENTRIES_PER_REQUEST &&
      (end === at || bytes + entries[end]!.size <= BATCH_BYTES);
      end++
    ) {
      bytes += entries[end]!.size;
    }
    const batch = entries.slice(at, end);
    const read = await withContent(archive, (content) =>
      readArchiveEntries(content, batch),
    );
    if (read.status === "unreadable") throw failureOf(read.reason);
    yield batch.map((entry, i) => ({ entry, content: read.contents[i]! }));
    at = end;
  }
}

/** Writes contents to the keys that were registered for them, in their order. */
export async function writeContents(
  keys: readonly string[],
  contents: readonly Uint8Array[],
): Promise<StoredContent[]> {
  const stored: StoredContent[] = [];
  for (let at = 0; at < contents.length; at += WRITES) {
    const written = contents.slice(at, at + WRITES).map(async (content, i) => {
      const storageKey = keys[at + i]!;
      const file = await getStorage().write(
        storageKey,
        (async function* () {
          yield content;
        })(),
        content.length,
      );
      return { storageKey, ...file };
    });
    stored.push(...(await Promise.all(written)));
  }
  return stored;
}
