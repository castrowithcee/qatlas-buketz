import { addAbortSignal, type Readable } from "node:stream";
import type { Actor } from "@/lib/auth/actor";
import { readBoardForExport } from "@/lib/boards";
import { outsideSnapshot } from "@/lib/db/snapshot";
import { openFileVersion, type MissingContent } from "@/lib/files";
import type { ExportScope } from "@/lib/places/private";
import { gathered } from "./json";
import { safeBaseName } from "./names";
import type { ListedBoard } from "./workspace-lists";
import { zip, type ZipEntry } from "./zip";

type FileVersion = { id: string; version: number };
type MissingFile = FileVersion & {
  /** incomplete: the archive has the content, but not as many bytes as it should have. */
  reason: MissingContent | "incomplete";
};

/** A name that every system takes, with the extension of the file. */
export function nameInArchive(fileName: string): string {
  const extension = /\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0] ?? "";
  const base = fileName.slice(0, fileName.length - extension.length);
  return safeBaseName(base, "Datei") + extension;
}

/** Where an archive has the content of a file. */
export const pathInArchive = (id: string, fileName: string) =>
  `files/${id}/${nameInArchive(fileName)}`;

type ArchiveInput = {
  actor: Actor;
  /** Complete once the document is written. */
  files: readonly FileVersion[];
  /** Likewise. */
  boards: readonly ListedBoard[];
  scope?: ExportScope;
  /** Awaited before the board of a place. */
  enterPlaces: (placeIds: string[]) => Promise<void>;
  /** Awaited after the document and the boards, which show the same state, and before the first file. */
  documentDone: () => Promise<void>;
  /** Awaited before each file, for many of them can go by without a byte to send. */
  check: () => Promise<void>;
  /** Closes the file that is being read. */
  signal: AbortSignal;
};

/**
 * A ZIP with the document of an export as export.json, each of its boards under boards/ID/, the content
 * of each of its files under files/ID/ and what of them is missing in missing.json. Nothing is read
 * before it is asked for.
 */
export const workspaceArchive = (
  document: AsyncIterable<Buffer>,
  input: ArchiveInput,
): AsyncGenerator<Buffer> => gathered(zip(archiveEntries(document, input)));

/** The same as entries, for an archive that has more. */
export async function* archiveEntries(
  document: AsyncIterable<Buffer>,
  input: ArchiveInput,
): AsyncGenerator<ZipEntry> {
  const { actor, files, boards, scope, enterPlaces } = input;
  const { documentDone, check, signal } = input;
  yield { name: "export.json", content: document };
  const unreadable: { id: string; reason: "unreadable" }[] = [];
  for (const { id, name, placeId } of boards) {
    await enterPlaces([placeId]);
    const board = await readBoardForExport(actor, id, scope);
    if (!board) throw new Error("A listed board cannot be read");
    if (board.content === null) {
      unreadable.push({ id, reason: "unreadable" });
      continue;
    }
    yield {
      name: `boards/${id}/${safeBaseName(name, "Board")}.excalidraw`,
      data: Buffer.from(board.content),
    };
  }
  await documentDone();
  const missing: MissingFile[] = [];
  for (const { id, version } of files) {
    await check();
    const found = await outsideSnapshot(() =>
      openFileVersion(actor, id, version),
    );
    if (found.status !== "ok") {
      missing.push({ id, version, reason: found.status });
      continue;
    }
    const { name, size } = found;
    const content = closedWith(signal, found.content);
    let read = 0;
    yield {
      name: pathInArchive(id, name),
      size,
      stored: true,
      content: (async function* () {
        for await (const chunk of content) {
          read += chunk.length;
          yield chunk;
        }
      })(),
    };
    if (read !== size) missing.push({ id, version, reason: "incomplete" });
  }
  const text = JSON.stringify({ files: missing, boards: unreadable });
  yield { name: "missing.json", data: Buffer.from(text) };
}

/** Also while nobody reads the content, or while a read of it hangs. */
export function closedWith(signal: AbortSignal, content: Readable): Readable {
  // Without a listener the end by the signal would be an error of the process.
  return addAbortSignal(
    signal,
    content.on("error", () => {}),
  );
}
