/**
 * The archive of pages, shared by its export and whoever reads it back. Without database access.
 *
 * In the ZIP: manifest.json, pages/page-N/{content.json,page.md,page.html,symbol.png} and
 * files/file-N/NAME.
 * The content is the block format with ids of the archive in the place of every id of an object:
 * page-N and file-N are in the archive, outside-N is listed in the manifest and is not, "hidden" is
 * one the account did not see. None of them names an object of the instance that reads the archive,
 * so only page-N and file-N may ever be resolved. Ids inside unknown blocks, in texts and in
 * addresses stay as they are written.
 */

import { z } from "zod";
import { canonical } from "@/lib/pages/format/canonical";
import { HIDDEN_TARGET, type Page } from "@/lib/pages/format/types";
import { visitTargets } from "@/lib/pages/format/visit-targets";
import type { ObjectKind } from "@/lib/pages/format/write-inline";

export const PAGE_ARCHIVE_FORMAT = "qatlas-one-page";
/** Goes up when a member changes its meaning or goes away, not when one is added. */
export const PAGE_ARCHIVE_FORMAT_VERSION = 1;
export const PAGE_ARCHIVE_MANIFEST = "manifest.json";

/** What was exported. All but the first two are a place with all of its pages. */
export const PAGE_ARCHIVE_SOURCES = [
  "page",
  "tree",
  "teamspace",
  "project",
  "personal",
] as const;
export const PAGE_ARCHIVE_MISSING = [
  "pending",
  "blocked",
  "replaced",
  "unavailable",
] as const;

/** The database stores no other. */
const storable = z
  .string()
  .refine((text) => !text.includes("\0") && text.isWellFormed());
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
      /** Deprecated, see labels: the name of the first label, or of the page type that pages without one had. */
      type: z.string(),
      /** Names of the labels. Missing in archives from before pages had labels, only then type counts. */
      labels: z.array(z.string()).optional(),
      /**
       * The values of the custom fields. Missing in archives from before pages had them, and only then the archive says
       * nothing about them. An option is its name, several are a list.
       */
      fields: z
        .array(
          z.object({
            name: storable,
            /** Not only those of today: a type that comes later must not make the archive unreadable. */
            type: storable,
            /** null: there is one, but the archive leaves it out, as it does with every person. */
            value: z.union([
              storable,
              z.number(),
              z.boolean(),
              z.array(storable),
              z.null(),
            ]),
          }),
        )
        .optional(),
      /** null: the stored content is broken, markdown and html are null then too. */
      content: pagePath("content\\.json").nullable(),
      /** Also null when the content is of a newer block format. */
      markdown: pagePath("page\\.md").nullable(),
      html: pagePath("page\\.html").nullable(),
      /** What stands beside the title. Missing in archives from before there were symbols. */
      symbol: z
        .object({
          icon: z
            .string()
            .regex(/^[a-z0-9-]{1,60}$/)
            .nullable(),
          color: z
            .string()
            .regex(/^#[0-9a-f]{6}$/)
            .nullable(),
          showsImage: z.boolean(),
          image: pagePath("symbol\\.(?:png|jpg|webp)").nullable(),
        })
        .nullable()
        .optional(),
      /** When it is to be checked again. Missing without a day and in archives from before there was one. */
      review: z
        .object({
          /** The period that begins anew with each check, null for a day that somebody named. */
          days: z.int().positive().nullable(),
          // Far from where days have no year that a database takes.
          dueOn: z.iso.date().refine((day) => day >= "1900"),
        })
        .nullable()
        .optional(),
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
        // Bounded: V8 may run out of stack with a few megabytes of name. The import takes no longer path.
        .regex(/^files\/file-[1-9]\d{0,6}\/[^/\\]{1,1024}$/)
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
        "app",
        "board",
        "account",
      ]),
      /** null for what is gone for good. */
      title: z.string().nullable(),
    }),
  ),
  /** How often the content points to something the account did not see. */
  hiddenReferences: z.int().min(0),
});

/** By the type of a block the attribute that names something within its object. */
const INSIDE: Record<string, string> = { base: "view", app: "start" };

export type PageArchiveManifest = z.infer<typeof pageArchiveManifestSchema>;
export type ArchivedReview = NonNullable<
  PageArchiveManifest["pages"][number]["review"]
>;

/**
 * The page with what replace gives for the id of every object it points to, in the canonical
 * spelling. hidden counts the references that hide their target already. Changes the given page.
 */
export function rewriteTargets(
  page: Page,
  replace: (kind: ObjectKind, id: string) => string,
): { page: Page; hidden: number } {
  let hidden = 0;
  visitTargets(page.content ?? [], ({ node, attribute, kind, id }) => {
    if (id === HIDDEN_TARGET) hidden++;
    else node.attrs[attribute] = replace(kind, id);
    // An archive holds no base and no app, and so none of their views and pages.
    const inside = INSIDE[node.type as string];
    if (inside && node.attrs[inside] !== undefined) {
      node.attrs[inside] = HIDDEN_TARGET;
    }
  });
  return { page: canonical(page), hidden };
}
