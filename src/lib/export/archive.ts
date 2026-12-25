import { addAbortSignal, type Readable } from "node:stream";
import type { Actor } from "@/lib/auth/actor";
import { readBoardForExport } from "@/lib/boards";
import { outsideSnapshot } from "@/lib/db/snapshot";
import { openFileVersion, type MissingContent } from "@/lib/files";
import type { ExportScope } from "@/lib/places/private";
import { safeBaseName } from "./names";
import type { ListedBoard } from "./workspace-lists";
import type { ZipEntry } from "./zip";

export type FileVersion = {
  id: string;
  version: number;
  /** In the archive, when a document names it. Otherwise it follows from the name that the file has by then. */
  path?: string;
};
export type MissingFile = Pick<FileVersion, "id" | "version"> & {
  /** incomplete: the archive has the content, but not as many bytes as it should have. */
  reason: MissingContent | "incomplete";
};

/** Where the content of a file is: the only entry of its folder. */
export const pathInArchive = (id: string, fileName: string) =>
  `files/${id}/${nameInArchive(fileName)}`;

/** A name that every system takes, with the extension of the file. */
export function nameInArchive(fileName: string): string {
  const extension = /\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0] ?? "";
  const base = fileName.slice(0, fileName.length - extension.length);
  return safeBaseName(base, "Datei") + extension;
}

/** The files that the documents of an archive name. A file that several of them name is there once. */
export function collectFiles() {
  const files = new Map<string, FileVersion>();
  return {
    files,
    onFile: (file: FileVersion) => {
      const key = `${file.id} ${file.version}`;
      // The first one may tell a path.
      if (!files.has(key)) files.set(key, file);
    },
  };
}

type ArchiveInput = {
  actor: Actor;
  /** Those of collectFiles, complete once the document is written. */
  files: ReadonlyMap<string, FileVersion>;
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
 * The document of an export as export.json, each of its boards under boards/ID/, the content of each of
 * its files under files/ID/ and what of them is missing in missing.json. Nothing is read before it is
 * asked for.
 */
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
  yield* fileEntries(files.values(), missing, { actor, check, signal });
  const text = JSON.stringify({ files: missing, boards: unreadable });
  yield { name: "missing.json", data: Buffer.from(text) };
}

/** The contents of these files, once the snapshot is given up. missing gets those that are not to be had. */
export async function* fileEntries(
  files: Iterable<FileVersion>,
  missing: MissingFile[],
  { actor, check, signal }: Pick<ArchiveInput, "actor" | "check" | "signal">,
): AsyncGenerator<ZipEntry> {
  const written = new Set<string>();
  for (const { id, version, path } of files) {
    await check();
    // A list names the own upload that the virus scan has not released yet, a base the version before it. There
    // is one content in a folder.
    if (written.has(id)) {
      missing.push({ id, version, reason: "unavailable" });
      continue;
    }
    const found = await outsideSnapshot(() =>
      openFileVersion(actor, id, version),
    );
    if (found.status !== "ok") {
      missing.push({ id, version, reason: found.status });
      continue;
    }
    written.add(id);
    const { name, size } = found;
    const content = closedWith(signal, found.content);
    let read = 0;
    yield {
      name: path ?? pathInArchive(id, name),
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
}

/** Also while nobody reads the content, or while a read of it hangs. */
export function closedWith(signal: AbortSignal, content: Readable): Readable {
  // Without a listener the end by the signal would be an error of the process.
  return addAbortSignal(
    signal,
    content.on("error", () => {}),
  );
}
