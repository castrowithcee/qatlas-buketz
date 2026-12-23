/**
 * What an import would do with the pages and files of a collection, against what is in Buketz and
 * what the last import wrote there. Without database access.
 */

import type { LinkTarget, OpenLink, PageLinks } from "./analyze";
import {
  MAX_KEPT_FINDINGS,
  type PageImportChange,
  type PageImportKind,
} from "./rules";

export type Difference = {
  field: PageImportChange;
  /** In Buketz, null for a content. */
  oldValue: string | null;
  /** From the source, null for a content and for a parent that is still to come. */
  newValue: string | null;
  /** Whether somebody changed it in Buketz since the last import. */
  changedInBuketz: boolean;
};

/** What an earlier import wrote, or what is there now. */
type Page = {
  title: string;
  type: string | null;
  parentId: string | null;
  revision: number | null;
};
export type WrittenPage = Page & {
  sha256: string | null;
  /** By the key of the target, null where it stayed as text. */
  links: Record<string, string | null>;
};
type File = { title: string; sha256: string | null };

/** The id of what a link points at, or why there is none. */
export type Resolved =
  | { id: string }
  /** Comes with this import. */
  | { reason: "new" }
  | {
      reason:
        /** The import cannot take it over. */
        | "invalid"
        | "trashed"
        /** No task, or none the account sees. */
        | "dead"
        | "ambiguous";
    };
export type UnresolvedLink = Omit<OpenLink, "reason"> & {
  reason: Exclude<Resolved, { id: string }>["reason"];
};

/**
 * A target that is gone, in the trash or hidden is no reason to change a page: what the last import
 * wrote still says what the source says.
 */
export const hasNewLinks = (
  targets: readonly LinkTarget[],
  written: WrittenPage["links"],
  resolve: (key: string) => Resolved,
): boolean =>
  targets.some(({ key }) => {
    const now = resolve(key);
    return "id" in now ? written[key] !== now.id : now.reason === "new";
  });

const difference = (
  field: PageImportChange,
  now: string | null,
  source: string | null,
  written: string | null,
): Difference[] =>
  now === source
    ? []
    : [
        {
          field,
          oldValue: now,
          newValue: source,
          changedInBuketz: now !== written,
        },
      ];

export function comparePage(
  source: {
    title: string;
    type: string;
    sha256: string | null;
    /** undefined for a page that comes with this import. */
    parentId: string | null | undefined;
    hasNewLinks: boolean;
  },
  now: Page,
  written: WrittenPage,
): Difference[] {
  const isEdited = now.revision !== written.revision;
  return [
    ...difference("title", now.title, source.title, written.title),
    ...difference("type", now.type, source.type, written.type),
    ...(source.parentId === undefined
      ? [
          {
            field: "parent" as const,
            oldValue: now.parentId,
            newValue: null,
            changedInBuketz: now.parentId !== written.parentId,
          },
        ]
      : difference("parent", now.parentId, source.parentId, written.parentId)),
    ...(isEdited || source.sha256 !== written.sha256 || source.hasNewLinks
      ? [
          {
            field: "content" as const,
            oldValue: null,
            newValue: null,
            changedInBuketz: isEdited,
          },
        ]
      : []),
  ];
}

export const compareFile = (
  source: File,
  now: File,
  written: File,
): Difference[] => [
  ...difference("title", now.title, source.title, written.title),
  ...(now.sha256 === source.sha256
    ? []
    : [
        {
          field: "content" as const,
          oldValue: null,
          newValue: null,
          changedInBuketz: now.sha256 !== written.sha256,
        },
      ]),
];

/** The links of a page that stay as text, the first ones by their line and the number of all. */
export function unresolvedLinks(
  links: PageLinks,
  resolve: (key: string) => Resolved,
): { items: UnresolvedLink[]; count: number } {
  const items: UnresolvedLink[] = [...links.open];
  let count = links.openCount;
  for (const { key, line, text, count: times } of links.targets) {
    const now = resolve(key);
    if ("id" in now || now.reason === "new") continue;
    const kind = key.slice(0, key.indexOf(":")) as "page" | "file" | "issue";
    items.push({ line, text, kind, reason: now.reason });
    count += times;
  }
  items.sort((a, b) => a.line - b.line);
  return { items: items.slice(0, MAX_KEPT_FINDINGS), count };
}

export type Row = {
  number: number;
  kind: PageImportKind;
  path: string;
  parent: number | null;
  hasError: boolean;
  /** Whether there are pages below it, which keep their place without its content. */
  isFolder: boolean;
  /** Of an earlier import, null when there is none. */
  known: { id: string; trashed: boolean } | null;
};
/** What an item is in the place before the import, or why it does not come. */
export type Standing =
  | { state: "known"; id: string }
  | { state: "new" }
  | { state: "trashed"; id: string }
  | {
      state: "invalid";
      /** Its own content, or the page it would lie under. */
      because: "error" | "parent_trashed" | "parent_missing";
    };

/** By number. The rows have every parent before its children. */
export function standingsOf(rows: readonly Row[]): Map<number, Standing> {
  const standings = new Map<number, Standing>();
  for (const { number, parent, hasError, isFolder, known } of rows) {
    const above = parent === null ? undefined : standings.get(parent);
    let standing: Standing;
    if (known) {
      standing = known.trashed
        ? { state: "trashed", id: known.id }
        : { state: "known", id: known.id };
    } else if (above?.state === "trashed") {
      standing = { state: "invalid", because: "parent_trashed" };
    } else if (above?.state === "invalid") {
      standing = { state: "invalid", because: "parent_missing" };
    } else if (hasError && !isFolder) {
      standing = { state: "invalid", because: "error" };
    } else standing = { state: "new" };
    standings.set(number, standing);
  }
  return standings;
}
