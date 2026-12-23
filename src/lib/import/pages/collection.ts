/**
 * The entries of an upload as a tree of pages and the files beside them. Paths are only text, never
 * paths of a file system. Without database access.
 */

export interface SourceEntry {
  path: string;
  size: number;
  directory: boolean;
}

export interface CollectionPage {
  /** Path in the source: of the folder for a folder, also once it gets a README, else of the file. */
  origin: string;
  parent: string | null;
  /** Name of the folder, or of the file with its extension. */
  name: string;
  /** The Markdown file with the content, null for a folder without README or index. */
  source: string | null;
}

export interface CollectionFile {
  path: string;
  size: number;
}

export type SkippedKind = "macos" | "hidden" | "system";

export type CollectionResult =
  | {
      ok: true;
      /** Parents stand before their children. */
      pages: CollectionPage[];
      /** Everything that is no Markdown. */
      files: CollectionFile[];
      /** Paths that came more than once; the first entry counts. */
      duplicates: string[];
      skipped: Record<SkippedKind, number>;
      /** The single folder around everything, left out of all paths. */
      strippedRoot: string | null;
    }
  | { ok: false; error: { code: "unsafe_path"; index: number } };

export const MARKDOWN_EXTENSION = /\.(?:md|markdown)$/i;
/** In bytes. Keeps the lookup of links linear, and a path fits into an index of the database. */
const MAX_PATH_LENGTH = 1_024;
const MAX_SEGMENTS = 32;

/** The segments of a path, null when it could leave the collection. */
function segmentsOf(path: string): string[] | null {
  if (/[\0\\]/.test(path) || /^(?:\/|[A-Za-z]:)/.test(path)) return null;
  const segments = path
    .toWellFormed()
    .normalize("NFC")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
  const isTooLong =
    new TextEncoder().encode(segments.join("/")).length > MAX_PATH_LENGTH ||
    segments.length > MAX_SEGMENTS;
  return isTooLong || segments.includes("..") ? null : segments;
}

/** A path as the collection names it, before a root is left out. Null for an unsafe or empty one. */
export const normalizePath = (path: string): string | null =>
  segmentsOf(path)?.join("/") || null;

function skippedAs(segments: string[]): SkippedKind | null {
  if (segments.includes("__MACOSX")) return "macos";
  if (segments.some((segment) => segment.startsWith("."))) return "hidden";
  return /^(?:thumbs\.db|desktop\.ini)$/i.test(segments.at(-1)!)
    ? "system"
    : null;
}

const parentOf = (path: string) =>
  path.slice(0, Math.max(0, path.lastIndexOf("/")));
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * `stripRoot` leaves out a folder that holds everything, as ZIP files often have one. A repeated
 * import passes what the first one did, so that the paths stay the same.
 */
export function buildCollection(
  entries: readonly SourceEntry[],
  { stripRoot = true }: { stripRoot?: boolean } = {},
): CollectionResult {
  const skipped = { macos: 0, hidden: 0, system: 0 };
  const kept: { segments: string[]; size: number; directory: boolean }[] = [];
  for (const [index, { path, size, directory }] of entries.entries()) {
    const segments = segmentsOf(path);
    if (!segments) {
      return { ok: false, error: { code: "unsafe_path", index } };
    }
    if (segments.length === 0) continue;
    const kind = skippedAs(segments);
    if (kind) skipped[kind]++;
    else kept.push({ segments, size, directory });
  }

  const root = kept[0]?.segments[0];
  const isWrapped =
    stripRoot &&
    kept.some(({ directory }) => !directory) &&
    kept.every(
      ({ segments, directory }) =>
        segments[0] === root && (segments.length > 1 || directory),
    );

  const found = new Map<string, number>();
  const duplicates = new Set<string>();
  for (const { segments, size, directory } of kept) {
    const path = segments.slice(isWrapped ? 1 : 0).join("/");
    if (directory || path === "") continue;
    if (found.has(path)) duplicates.add(path);
    else found.set(path, size);
  }

  const paths = [...found.keys()].sort();
  const documents = paths.filter((path) => MARKDOWN_EXTENSION.test(path));
  const folders = new Set<string>();
  for (const path of documents) {
    for (let at = parentOf(path); at && !folders.has(at); at = parentOf(at)) {
      folders.add(at);
    }
  }

  // README before index; whichever is left over is a page of its own.
  const contents = new Map<string, string>();
  for (const stem of ["readme", "index"]) {
    for (const path of documents) {
      const folder = parentOf(path);
      const name = nameOf(path).replace(MARKDOWN_EXTENSION, "").toLowerCase();
      if (folder && name === stem && !contents.has(folder)) {
        contents.set(folder, path);
      }
    }
  }

  const used = new Set(contents.values());
  const page = (origin: string, source: string | null): CollectionPage => ({
    origin,
    parent: parentOf(origin) || null,
    name: nameOf(origin),
    source,
  });
  const pages = [
    ...[...folders].map((folder) => page(folder, contents.get(folder) ?? null)),
    ...documents
      .filter((path) => !used.has(path))
      .filter((path) => {
        // A folder and a file of one name exist only in a crafted archive.
        if (folders.has(path)) duplicates.add(path);
        return !folders.has(path);
      })
      .map((path) => page(path, path)),
  ].sort((a, b) => (a.origin < b.origin ? -1 : 1));

  return {
    ok: true,
    pages,
    files: paths
      .filter((path) => !MARKDOWN_EXTENSION.test(path))
      .map((path) => ({ path, size: found.get(path)! })),
    duplicates: [...duplicates],
    skipped,
    strippedRoot: isWrapped ? root! : null,
  };
}
