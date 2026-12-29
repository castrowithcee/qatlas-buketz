/** What a page may look like. Without database access, so client components can use it too. */

import { withoutMarkdownExtension } from "../files/rules";

export const PAGE_TITLE_MAX_LENGTH = 200;
/** What a page without a title is stored and shown as. */
export const UNTITLED_PAGE = "Ohne Titel";
/** In bytes as UTF-8. */
export const CONTENT_MAX_BYTES = 1_000_000;
/** A page and everything below it, moved to another place in one transaction. */
export const PAGE_MOVE_MAX_PAGES = 2_000;
/** Pages named for one move, each with everything below it. */
export const PAGE_MOVE_MAX_NAMED = 100;
/** What one move copies at most: files, their size together, and pages that show them. */
export const COPY_MAX_FILES = 100;
export const COPY_MAX_BYTES = 500 * 1024 * 1024;
export const COPY_MAX_PAGES = 200;

/** Trimmed title in one line; null when empty, too long or with characters no title has. */
export function normalizePageTitle(input: string): string | null {
  const title = input.trim().replace(/\s+/g, " ");
  return title !== "" &&
    title.length <= PAGE_TITLE_MAX_LENGTH &&
    title.isWellFormed() &&
    !/\p{Cc}/u.test(title)
    ? title
    : null;
}

/** A file name always makes a title, ".md" alone as it is. */
export function titleFromName(name: string): string {
  const cut = (value: string) =>
    normalizePageTitle(value.slice(0, PAGE_TITLE_MAX_LENGTH).toWellFormed());
  // Control characters are no reason to have no title.
  const clean = name.replace(/\p{Cc}/gu, " ");
  return cut(withoutMarkdownExtension(clean)) ?? cut(clean) ?? UNTITLED_PAGE;
}

export function checkContent(
  content: string,
): "ok" | "too_large" | "not_storable" {
  // PostgreSQL stores neither of them.
  if (content.includes("\0") || !content.isWellFormed()) return "not_storable";
  return new TextEncoder().encode(content).length > CONTENT_MAX_BYTES
    ? "too_large"
    : "ok";
}

/**
 * What keeps a page from being changed: `locked` everybody, against mistakes, `restricted` all but those on
 * its list. `none`: nothing does.
 */
export const PAGE_PROTECTIONS = ["none", "locked", "restricted"] as const;
export type PageProtection = (typeof PAGE_PROTECTIONS)[number];
/** People and groups that one call names for a restricted page. */
export const PAGE_EDITORS_MAX = 200;

/** Why a version was made. */
export const SAVE_REASONS = [
  /** The page rested for five minutes, or its first unsaved change was half an hour ago. */
  "automatic",
  /** Somebody asked for it and gave it a name. */
  "requested",
  /** What others had changed when an agent was about to write. */
  "before_agent",
  /** What an agent has written. */
  "agent",
  "before_restore",
  "before_conversion",
] as const;
export type SaveReason = (typeof SAVE_REASONS)[number];
/** `change`: title, labels or text were changed while the page had its content as Markdown. */
export const VERSION_REASONS = ["change", ...SAVE_REASONS] as const;

/** What can be different about a block that two versions of a page have. */
export const BLOCK_DIFFERENCES = [
  /** It is another type of block now. */
  "type",
  "attributes",
  /** Words of its own text. */
  "text",
  /** Marks on words that stayed. */
  "format",
  /** Anything else in it: whole cells of a row, or the inside of an unknown block. */
  "content",
] as const;
