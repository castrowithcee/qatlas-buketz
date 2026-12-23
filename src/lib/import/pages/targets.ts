/** What a link of a collection points at, found as Obsidian finds it. Without database access. */

import {
  MARKDOWN_EXTENSION,
  type CollectionPage,
  type CollectionFile,
} from "./collection";

/** `path` is the origin of a page or the path of a file. */
export interface Target {
  kind: "page" | "file";
  path: string;
}

export interface TargetIndex {
  exact: Map<string, Target>;
  /** By every end of a path in lower case; null where several targets have it. */
  suffix: Map<string, Target | null>;
}

export function buildTargetIndex({
  pages,
  files,
}: {
  pages: readonly Pick<CollectionPage, "origin" | "source">[];
  files: readonly Pick<CollectionFile, "path">[];
}): TargetIndex {
  const exact = new Map<string, Target>();
  const suffix = new Map<string, Target | null>();
  const add = (path: string, target: Target) => {
    if (!exact.has(path)) exact.set(path, target);
    const segments = path.toLowerCase().split("/");
    for (let from = 0; from < segments.length; from++) {
      const key = segments.slice(from).join("/");
      const known = suffix.get(key);
      if (known === undefined) suffix.set(key, target);
      else if (known && known.path !== target.path) suffix.set(key, null);
    }
  };
  const addDocument = (path: string, target: Target) => {
    add(path, target);
    // Only for the ends: `a` as an exact path is the folder, `a.md` is asked for first anyway.
    const stem = path.replace(MARKDOWN_EXTENSION, "").toLowerCase().split("/");
    for (let from = 0; from < stem.length; from++) {
      const key = stem.slice(from).join("/");
      const known = suffix.get(key);
      if (known === undefined) suffix.set(key, target);
      else if (known && known.path !== target.path) suffix.set(key, null);
    }
  };
  for (const { origin, source } of pages) {
    const target: Target = { kind: "page", path: origin };
    if (source !== origin) add(origin, target);
    if (source) addDocument(source, target);
  }
  for (const { path } of files) add(path, { kind: "file", path });
  return { exact, suffix };
}

/** The path from a folder, null when it leaves the collection. */
function join(folder: string, path: string): string | null {
  const segments = folder ? folder.split("/") : [];
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
    } else if (segment !== "" && segment !== ".") segments.push(segment);
  }
  return segments.join("/");
}

/**
 * The exact path, from the folder of the document for a Markdown link or one with `./`, else the
 * only target whose path ends that way.
 */
export function findTarget(
  index: TargetIndex,
  link: string,
  folder: string,
  isRelative: boolean,
): Target | "dead" | "ambiguous" {
  const path = link.normalize("NFC");
  const fromFolder = /^\.\.?(?:\/|$)/.test(path);
  const places = [
    ...(path.startsWith("/") ? [] : isRelative || fromFolder ? [folder] : []),
    ...(fromFolder ? [] : [""]),
  ];
  for (const place of places) {
    const joined = join(place, path);
    if (!joined) continue;
    for (const extension of [".md", ".markdown", ""]) {
      const found = index.exact.get(joined + extension);
      if (found) return found;
    }
  }
  const name = join("", path)?.toLowerCase();
  if (!name || fromFolder) return "dead";
  const found = index.suffix.get(name);
  return found === undefined ? "dead" : (found ?? "ambiguous");
}
