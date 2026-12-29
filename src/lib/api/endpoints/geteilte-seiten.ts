import { z } from "zod";
import { SHARED_CONTENT_FORMATS } from "@/lib/shares/formats";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { fileContentQuerySchema } from "./dateien";
import {
  MARKDOWN_MEDIA_TYPE,
  pageContentInsertQuerySchema,
  pageContentInsertSchema,
  pageContentSchema,
  pageContentWriteQuerySchema,
  pageContentWrittenSchema,
  pageParamsSchema,
  pageSchema,
  titleField,
} from "./projektwissen";
import { workspaceParamsSchema } from "./zugriff";

const refSchema = z.object({ id: z.uuid(), title: z.string() });

const listedShape = {
  ...refSchema.shape,
  canEdit: z.boolean().meta({
    description:
      "Whether the account may change title and content. false for a token that only reads, while the place is archived and while only others may change the page.",
  }),
};
export const SHARED_PAGE_FIELDS = Object.keys(listedShape);
export const sharedPageListQuerySchema = listQuery(
  SHARED_PAGE_FIELDS,
  SHARED_PAGE_FIELDS,
);
export const sharedPageCursorSchema = z.object({
  title: z.string().max(1000),
  id: z.uuid(),
});

const sharedPageSchema = z.object({
  ...listedShape,
  workspaceId: z.uuid(),
  version: z.int().meta({
    description:
      "Of the title, needed to change it. It is another one with another title and says nothing more.",
  }),
  updatedOn: z.string().meta({
    description:
      "Date of the last change of title, labels or content in UTC, YYYY-MM-DD.",
  }),
  protection: pageSchema.shape.protection,
  path: z.array(refSchema).meta({
    description:
      "The pages above it that are shared together with their subpages, the top one first. Empty as well when the page lies below others that are not shared like this.",
  }),
  hasSubpages: z.boolean().meta({
    description: "Whether it has subpages that are shared together with it.",
  }),
});

const subpageShape = {
  ...refSchema.shape,
  hasSubpages: sharedPageSchema.shape.hasSubpages,
};
export const SHARED_SUBPAGE_FIELDS = Object.keys(subpageShape);
export const sharedSubpageListQuerySchema = listQuery(
  SHARED_SUBPAGE_FIELDS,
  SHARED_SUBPAGE_FIELDS,
);
export const sharedSubpageCursorSchema = z.object({ id: z.uuid() });

const fileShape = {
  id: z.uuid(),
  name: z.string(),
  contentType: z
    .string()
    .meta({ description: "Determined from the content of the file." }),
  size: z.number().meta({ description: "In bytes." }),
  scanStatus: z.enum(["clean", "unscanned"]).meta({
    description: "unscanned: not known to be free of malware.",
  }),
};
export const SHARED_FILE_FIELDS = Object.keys(fileShape);
export const sharedFileListQuerySchema = listQuery(
  SHARED_FILE_FIELDS,
  SHARED_FILE_FIELDS,
);
export const sharedFileCursorSchema = z.object({
  name: z.string().max(200),
  id: z.uuid(),
});
export const sharedFileParamsSchema = pageParamsSchema.extend({
  fileId: z.uuid(),
});

export const sharedContentQuerySchema = z.strictObject({
  format: z.enum(SHARED_CONTENT_FORMATS).default("markdown").meta({
    description: "markdown to be read, html to be shown.",
  }),
});

export const sharedContentWriteQuerySchema = pageContentWriteQuerySchema.omit({
  section: true,
});
export const sharedPageChangeSchema = z.strictObject({
  version: versionField,
  title: titleField,
});

const listOf = (shape: z.ZodRawShape) =>
  z.object({
    data: z.array(z.object(shape).partial()),
    nextCursor: z.string().nullable().meta({
      description: "Cursor of the next page, null on the last page.",
    }),
  });

const PAGE = "/api/v1/shared-pages/{pageId}";
const NO_PLACE =
  "Nothing tells where the page lies, which pages are around it, who worked on it or at what time. 404 for a page that is not shared with the account, whether or not it exists, in the trash, and for a token that is restricted to places or leaves out personal areas.";

const NEEDS_EDIT =
  "Needs a share that lets the account edit the page, and a token that may write. 403 page_restricted while only others may change it, although the share would do. 409 page_locked while the page is locked, which no share can end.";
const NEW_TARGETS =
  "New references may only point to what the account sees without this page, or to pages that are shared with it. Everything else is refused like an object that does not exist, also what the page showed earlier. Files cannot be uploaded to a shared page.";

/** Sharing itself has none: a token shares nothing. */
export const geteilteSeitenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/shared-pages",
    summary: "The pages of a workspace that are shared with the account",
    description:
      "Pages that are shared with the account itself or with one of its groups and that it sees in no place, by title, paged with limit and cursor. Those that are only shared as subpages of another one are not listed. Empty for a token that is restricted to places or leaves out personal areas.",
    params: workspaceParamsSchema,
    query: sharedPageListQuerySchema,
    responses: { 200: listOf(listedShape) },
  },
  {
    method: "GET",
    path: PAGE,
    summary: "One page that is shared with the account",
    description: NO_PLACE,
    params: pageParamsSchema,
    responses: { 200: sharedPageSchema },
  },
  {
    method: "PATCH",
    path: PAGE,
    summary: "Change the title of a shared page",
    description: `Nothing else of it can be changed besides its content. ${NEEDS_EDIT} ${NO_PLACE}`,
    params: pageParamsSchema,
    body: sharedPageChangeSchema,
    responses: { 200: sharedPageSchema },
    versioned: true,
  },
  {
    method: "GET",
    path: `${PAGE}/subpages`,
    summary: "The subpages of a shared page",
    description: `Directly below it, in their order, as far as they are shared together with it, paged with limit and cursor. None for a page that is shared without its subpages. ${NO_PLACE}`,
    params: pageParamsSchema,
    query: sharedSubpageListQuerySchema,
    responses: { 200: listOf(subpageShape) },
  },
  {
    method: "GET",
    path: `${PAGE}/content`,
    summary: "The content of a shared page",
    description: `As Markdown or HTML, with 'Keine Berechtigung' in the place of the title for everything that the account does not see, also for links into this instance. The IDs of such objects are left out. The Markdown can be sent back like that of a page in a place. The ETag holds the revision, only for an account that may edit the page. ${NO_PLACE}`,
    params: pageParamsSchema,
    query: sharedContentQuerySchema,
    responses: { 200: "page" },
    errors: [503],
  },
  {
    method: "PUT",
    path: `${PAGE}/content`,
    summary: "Replace the content of a shared page",
    description: `Like that of a page in a place, for the whole page only: with the revision from the ETag in If-Match, as ${MARKDOWN_MEDIA_TYPE} or as JSON, with the same conflicts. Blocks that come back as they were read keep what they hold, also what reads 'Keine Berechtigung'. A block that is changed or left out would lose it: that is 409 content_would_be_lost with the loss hidden, unless allow_loss has it. ${NEW_TARGETS} ${NEEDS_EDIT} ${NO_PLACE}`,
    params: pageParamsSchema,
    query: sharedContentWriteQuerySchema,
    body: pageContentSchema,
    markdownBody: true,
    responses: { 200: pageContentWrittenSchema },
    versioned: "revision",
    errors: [413, 503],
  },
  {
    method: "POST",
    path: `${PAGE}/content`,
    summary: "Insert content into a shared page",
    description: `Like that of a page in a place: adds Markdown at position and leaves the rest as it is. ${NEW_TARGETS} ${NEEDS_EDIT} ${NO_PLACE}`,
    params: pageParamsSchema,
    query: pageContentInsertQuerySchema,
    body: pageContentInsertSchema,
    markdownBody: true,
    responses: { 200: pageContentWrittenSchema },
    versioned: "revision",
    errors: [413, 503],
  },
  {
    method: "GET",
    path: `${PAGE}/files`,
    summary: "The files that a shared page shows",
    description: `Sorted by the start of the name, paged with limit and cursor. Only files of the place of the page, others that it shows stay hidden. They follow a change of the content after a few seconds. ${NO_PLACE}`,
    params: pageParamsSchema,
    query: sharedFileListQuerySchema,
    responses: { 200: listOf(fileShape) },
  },
  {
    method: "GET",
    path: `${PAGE}/files/{fileId}/content`,
    summary: "Download a file of a shared page",
    description: `The current version, also in parts with Range and If-Range. 404 for a file that the page does not show and for one that the virus scan has not released. ${NO_PLACE}`,
    params: sharedFileParamsSchema,
    query: fileContentQuerySchema,
    responses: { 200: "binary" },
  },
];
