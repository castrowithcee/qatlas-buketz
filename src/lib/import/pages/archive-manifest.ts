/**
 * What an archive of pages says it holds, read from hostile input. Without database access. The format is in
 * src/lib/export/page-format.ts.
 */

import { withCurrentName } from "@/lib/former-name";
import {
  PAGE_ARCHIVE_FORMAT,
  PAGE_ARCHIVE_FORMAT_VERSION,
  PAGE_ARCHIVE_MANIFEST,
  pageArchiveManifestSchema,
  type PageArchiveManifest,
} from "@/lib/export/page-format";
import { normalizeFileName } from "@/lib/files/rules";
import { isObject } from "@/lib/pages/format/schema";
import { normalizePageTitle } from "@/lib/pages/rules";
import { normalizePath, type SourceEntry } from "./collection";
import type { ArchiveObject } from "./archive-page";
import type { PageImportError } from "./rules";

export type ManifestResult =
  | { status: "ok"; manifest: PageArchiveManifest }
  /** A file of this name that belongs to something else. */
  | { status: "foreign" }
  | { status: "refused"; error: PageImportError };

const refused = (error: PageImportError): ManifestResult => ({
  status: "refused",
  error,
});

export function readManifest(content: Uint8Array): ManifestResult {
  let input: unknown;
  try {
    input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(content),
    );
  } catch {
    return { status: "foreign" };
  }
  if (isObject(input)) input = withCurrentName(input);
  if (!isObject(input) || input.format !== PAGE_ARCHIVE_FORMAT) {
    return { status: "foreign" };
  }
  // Before the schema, which can only know its own version.
  if (
    Number.isInteger(input.formatVersion) &&
    (input.formatVersion as number) > PAGE_ARCHIVE_FORMAT_VERSION
  ) {
    return refused("archive_newer");
  }
  const parsed = pageArchiveManifestSchema.safeParse(input);
  return parsed.success && isConsistent(parsed.data)
    ? { status: "ok", manifest: parsed.data }
    : refused("archive_invalid");
}

const isUnique = (values: string[]) => new Set(values).size === values.length;

/** What the schema cannot say. A parent in front of its children also leaves no room for a cycle. */
function isConsistent({ pages, files, outside }: PageArchiveManifest): boolean {
  const seen = new Set<string>();
  const isTree = pages.every(({ id, parent }) => {
    const isPlaced = parent === null || seen.has(parent);
    seen.add(id);
    return isPlaced;
  });
  const isIn = (folder: string, paths: (string | null)[]) =>
    paths.every((path) => path === null || path.startsWith(`${folder}/`));
  return (
    isTree &&
    [pages, files].every((list) =>
      isUnique(list.map(({ origin }) => origin.toLowerCase())),
    ) &&
    [pages, files, outside].every((list) =>
      isUnique(list.map(({ id }) => id)),
    ) &&
    pages.every(
      ({ id, title, content, markdown, html, symbol }) =>
        normalizePageTitle(title) !== null &&
        isIn(`pages/${id}`, [content, markdown, html, symbol?.image ?? null]),
    ) &&
    files.every(
      ({ id, name, path, missing }) =>
        normalizeFileName(name) !== null &&
        (path === null) !== (missing === null) &&
        isIn(`files/${id}`, [path]),
    )
  );
}

/** Why the entries are not exactly those of the manifest, null when they are. Folders do not count. */
export function checkEntries(
  { pages, files }: PageArchiveManifest,
  entries: readonly SourceEntry[],
): PageImportError | null {
  const paths = entries.map(({ path }) => normalizePath(path));
  if (paths.includes(null)) return "unsafe_path";
  const found = entries.flatMap(({ directory }, i) =>
    directory ? [] : paths[i]!,
  );
  const expected = [
    PAGE_ARCHIVE_MANIFEST,
    ...pages.flatMap(({ content, markdown, html, symbol }) => [
      content,
      markdown,
      html,
      symbol?.image ?? null,
    ]),
    ...files.map(({ path }) => path),
  ].flatMap((path) => (path === null ? [] : (normalizePath(path) ?? path)));
  const isSame =
    isUnique(found) &&
    found.length === expected.length &&
    new Set([...found, ...expected]).size === found.length;
  return isSame ? null : "archive_entries";
}

/**
 * Foreign text for one line, null when nothing is left of it. Reads what stays instead of replacing the rest:
 * V8 may run out of stack with a pattern over megabytes of spaces.
 */
function oneLine(title: string | null) {
  let line = "";
  let end = 0;
  for (const { 0: part, index } of (title ?? "").matchAll(
    /[^\p{Cc}\s]{1,200}/gu,
  )) {
    line += (line !== "" && index > end ? " " : "") + part;
    end = index + part.length;
    if (line.length >= 200) break;
  }
  return line.slice(0, 200).toWellFormed() || null;
}

/** What the contents may point to, by the ids of the archive. */
export const objectsOf = ({
  pages,
  files,
  outside,
}: PageArchiveManifest): Map<string, ArchiveObject> =>
  new Map<string, ArchiveObject>([
    ...pages.map(({ id, title, origin }): [string, ArchiveObject] => [
      id,
      { kind: "page", title: oneLine(title), origin: origin.toLowerCase() },
    ]),
    ...files.map(({ id, name, origin }): [string, ArchiveObject] => [
      id,
      { kind: "file", title: oneLine(name), origin: origin.toLowerCase() },
    ]),
    ...outside.map(({ id, kind, title }): [string, ArchiveObject] => [
      id,
      { kind, title: oneLine(title), origin: null },
    ]),
  ]);
