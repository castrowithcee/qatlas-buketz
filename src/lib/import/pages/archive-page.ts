/**
 * The contents of an archive of pages, checked and without any object that is not part of it. Runs in the conversion
 * process, which hostile content may keep busy. Without database access.
 */

import { prepareRestore } from "@/lib/pages/collab/restore";
import { isObject, MARKS, NODES } from "@/lib/pages/format/schema";
import {
  FORMAT_VERSION,
  HIDDEN_TARGET,
  type Page,
} from "@/lib/pages/format/types";
import { checkPage } from "@/lib/pages/format/validate";
import {
  visitTargets,
  type TargetPlace,
} from "@/lib/pages/format/visit-targets";
import {
  EMPTY_PAGE,
  type ContentError,
  type LinkTarget,
  type PageLinks,
  type PageNotes,
} from "./analyze";
import { failedPage, replaceByText, toJson } from "./archive-targets";
import { MAX_KEPT_FINDINGS } from "./rules";

export interface ArchiveObject {
  kind: TargetPlace["kind"];
  title: string | null;
  /** Its id in the instance of the archive, null for one that the archive does not hold. */
  origin: string | null;
}

export interface ArchivePagesInput {
  /** Each a content.json. */
  documents: Uint8Array[];
  /** By the ids of the archive. */
  objects: ReadonlyMap<string, ArchiveObject>;
}

export interface ArchivePage {
  /**
   * The page as JSON. It points to nothing but pages and files of the archive, by their origin. So it is the same
   * whether the page was exported alone or with others, as long as it points to the same.
   */
  json: string | null;
  error: ContentError | null;
  links: PageLinks | null;
  notes: PageNotes | null;
}

export const readArchivePages = ({
  documents,
  objects,
}: ArchivePagesInput): ArchivePage[] =>
  documents.map((document) => readArchivePage(document, objects));

function readArchivePage(
  document: Uint8Array,
  objects: ArchivePagesInput["objects"],
): ArchivePage {
  let input: unknown;
  try {
    input = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(document),
    );
  } catch {
    return failedPage({ code: "invalid_content" });
  }
  // First, because a newer format may break the rules of this one.
  if (
    isObject(input) &&
    Number.isInteger(input.formatVersion) &&
    (input.formatVersion as number) > FORMAT_VERSION
  ) {
    return failedPage({ code: "newer_format" });
  }
  const check = checkPage(input);
  if (!check.ok) {
    const broken = check.issues.find(({ limit }) => limit !== undefined);
    return failedPage(
      broken
        ? { code: broken.code, limit: broken.limit }
        : { code: "invalid_content" },
    );
  }
  const { page } = check;
  const notes = closeUnknown(page);
  const links = replaceOutside(page, objects);
  const json = toJson(page);
  // Whether the page takes it, which also has a limit for what it stores.
  const result = prepareRestore({ base: EMPTY_PAGE, version: { json } });
  if (!result.ok) {
    const { code, ...rest } = result.error;
    return failedPage({ code, ...("limit" in rest && { limit: rest.limit }) });
  }
  return { json, error: null, links, notes };
}

function replaceOutside(
  page: Page,
  objects: ArchivePagesInput["objects"],
): PageLinks {
  const targets = new Map<string, LinkTarget>();
  const links: PageLinks = { targets: [], open: [], openCount: 0, hidden: 0 };
  visitTargets(page.content ?? [], (place) => {
    const { node, attribute, kind, id, block } = place;
    const found = objects.get(id);
    const object = found?.kind === kind ? found : undefined;
    if (object?.origin) {
      node.attrs[attribute] = object.origin;
      const key = `${kind}:${object.origin}`;
      const known = targets.get(key);
      if (known) known.count++;
      else {
        targets.set(key, { key, line: block, text: object.title!, count: 1 });
      }
      return;
    }
    replaceByText(place, object?.title ?? null);
    links.openCount++;
    if (id === HIDDEN_TARGET) links.hidden!++;
    else if (links.open.length < MAX_KEPT_FINDINGS) {
      links.open.push({
        line: block,
        text: object?.title ?? "",
        kind,
        reason: object ? "outside" : "dead",
      });
    }
  });
  links.targets = [...targets.values()];
  return links;
}

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Blocks, inline objects and marks that this version does not know stay as they are. A later one may know them, and
 * would then find an object of this instance behind an id that somebody wrote into them: that goes.
 */
function closeUnknown(page: Page): PageNotes {
  const notes: PageNotes = { items: [], omitted: 0 };
  const note = (value: string, line: number) => {
    if (notes.items.length === MAX_KEPT_FINDINGS) notes.omitted++;
    else {
      const code = "unknown_block";
      notes.items.push({
        code,
        line,
        value: value.slice(0, 200).toWellFormed(),
      });
    }
  };
  const stack = (page.content ?? [])
    .map((node, index) => [node as unknown, index + 1] as const)
    .reverse();
  while (stack.length > 0) {
    const [node, line] = stack.pop()!;
    if (!isObject(node)) continue;
    const type = node.type as string;
    if (type !== "text" && !NODES.has(type)) {
      note(type, line);
      hideIds(node);
      continue;
    }
    for (const mark of (node.marks ?? []) as { type: string }[]) {
      if (!MARKS.has(mark.type)) hideIds(mark);
    }
    for (const child of ((node.content ?? []) as unknown[]).toReversed()) {
      stack.push([child, line]);
    }
  }
  return notes;
}

/** checkPage has made sure that it is not nested deeply. */
function hideIds(value: object): void {
  const entries = value as Record<string, unknown>;
  for (const [key, it] of Object.entries(entries)) {
    if (typeof it === "string" && UUID.test(it)) entries[key] = HIDDEN_TARGET;
    else if (typeof it === "object" && it !== null) hideIds(it);
  }
}
