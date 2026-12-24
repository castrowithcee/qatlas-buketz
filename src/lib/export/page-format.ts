/**
 * The archive of pages, shared by its export and whoever reads it back. Without database access.
 *
 * In the ZIP: manifest.json, pages/page-N/{content.json,page.md,page.html} and files/file-N/NAME.
 * The content is the block format with ids of the archive in the place of every id of an object:
 * page-N and file-N are in the archive, outside-N is listed in the manifest and is not, "hidden" is
 * one the account did not see. None of them names an object of the instance that reads the archive,
 * so only page-N and file-N may ever be resolved. Ids inside unknown blocks, in texts and in
 * addresses stay as they are written.
 */

import { z } from "zod";
import { canonical } from "@/lib/pages/format/canonical";
import { isObject, NODES } from "@/lib/pages/format/schema";
import { HIDDEN_TARGET, type Page } from "@/lib/pages/format/types";
import type { TitleKind } from "@/lib/pages/format/write-inline";

export const PAGE_ARCHIVE_FORMAT = "buketz-page";
/** Goes up when a member changes its meaning or goes away, not when one is added. */
export const PAGE_ARCHIVE_FORMAT_VERSION = 1;
export const PAGE_ARCHIVE_MANIFEST = "manifest.json";

export const PAGE_ARCHIVE_SOURCES = ["page", "tree", "teamspace"] as const;
export const PAGE_ARCHIVE_MISSING = [
  "pending",
  "blocked",
  "replaced",
  "unavailable",
] as const;

const pageId = z.string().regex(/^page-[1-9]\d{0,6}$/);
const fileId = z.string().regex(/^file-[1-9]\d{0,6}$/);
const pagePath = (name: string) =>
  z.string().regex(new RegExp(`^pages/page-[1-9]\\d{0,6}/${name}$`));

export const pageArchiveManifestSchema = z.object({
  format: z.literal(PAGE_ARCHIVE_FORMAT),
  formatVersion: z.literal(PAGE_ARCHIVE_FORMAT_VERSION),
  /** The only member that differs between two exports of the same state. */
  exportedAt: z.iso.datetime(),
  source: z.object({
    kind: z.enum(PAGE_ARCHIVE_SOURCES),
    title: z.string(),
  }),
  /** Parents before their children, siblings in their order. */
  pages: z.array(
    z.object({
      id: pageId,
      /** The same in every export of this page: what a second import knows it by. */
      origin: z.uuid(),
      parent: pageId.nullable(),
      title: z.string(),
      /** Name of the page type. */
      type: z.string(),
      /** null: the stored content is broken, markdown and html are null then too. */
      content: pagePath("content\\.json").nullable(),
      /** Also null when the content is of a newer block format. */
      markdown: pagePath("page\\.md").nullable(),
      html: pagePath("page\\.html").nullable(),
    }),
  ),
  files: z.array(
    z.object({
      id: fileId,
      origin: z.uuid(),
      name: z.string(),
      contentType: z.string(),
      size: z.int().min(0),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      /** null when the content is missing, then missing says why. */
      path: z
        .string()
        .regex(/^files\/file-[1-9]\d{0,6}\/[^/\\]+$/)
        .nullable(),
      missing: z.enum(PAGE_ARCHIVE_MISSING).nullable(),
    }),
  ),
  /** Objects the content points to that are not part of the archive. */
  outside: z.array(
    z.object({
      id: z.string().regex(/^outside-[1-9]\d{0,6}$/),
      kind: z.enum([
        "page",
        "task",
        "project",
        "teamspace",
        "file",
        "base",
        "account",
      ]),
      /** null when the app shows none, such as for a base. */
      title: z.string().nullable(),
    }),
  ),
  /** How often the content points to something the account did not see. */
  hiddenReferences: z.int().min(0),
});

export type PageArchiveManifest = z.infer<typeof pageArchiveManifestSchema>;

/**
 * The page with what replace gives for the id of every object it points to, in the canonical
 * spelling. hidden counts the references that hide their target already. Changes the given page.
 */
export function rewriteTargets(
  page: Page,
  replace: (kind: TitleKind, id: string) => string,
): { page: Page; hidden: number } {
  let hidden = 0;
  const to = (kind: unknown, id: unknown) => {
    if (id !== HIDDEN_TARGET) return replace(kind as TitleKind, id as string);
    hidden++;
    return id;
  };
  // Reversed, so that the calls come in document order.
  const stack: unknown[] = [...(page.content ?? [])].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isObject(node) || !NODES.has(node.type as string)) continue;
    if (isObject(node.attrs)) {
      const { attrs } = node;
      if (node.type === "mention") {
        attrs.account = to("account", attrs.account);
      } else if (node.type === "image" || node.type === "file") {
        attrs.file = to("file", attrs.file);
      } else if (node.type === "base") {
        attrs.base = to("base", attrs.base);
        // There are no views of a base yet, so there is none to name.
        if (attrs.view !== undefined) attrs.view = HIDDEN_TARGET;
      } else if (
        (node.type === "reference" || node.type === "bookmark") &&
        attrs.target !== undefined
      ) {
        attrs.target = to(attrs.kind, attrs.target);
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content.toReversed()) stack.push(child);
    }
  }
  return { page: canonical(page), hidden };
}
