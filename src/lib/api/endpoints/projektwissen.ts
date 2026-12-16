import { z } from "zod";
import {
  CONTENT_MAX_BYTES,
  DOCUMENT_TITLE_MAX_LENGTH,
} from "@/lib/documents/rules";
import { versionField, type Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

export const MARKDOWN_MEDIA_TYPE = "text/markdown";

const editorsOnly =
  "null unless the account may edit in the project, because only then it may see who worked when.";
const summaryShape = {
  id: z.uuid(),
  projectId: z.uuid(),
  title: z.string(),
  type: z.uuid().meta({
    description: "Entry of the catalog document-types of the workspace.",
  }),
  version: z
    .int()
    .meta({ description: "The current version, needed to change it." }),
  updatedOn: z
    .string()
    .meta({ description: "Date of the last change in UTC, YYYY-MM-DD." }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${editorsOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token it was created with, if any. ${editorsOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${editorsOnly}` }),
  updatedBy: z
    .uuid()
    .nullable()
    .meta({
      description: `Account id of the current version, ${editorsOnly}`,
    }),
  updatedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token of the current version, if any. ${editorsOnly}`,
    }),
  updatedAt: z
    .string()
    .nullable()
    .meta({
      description: `Time of the current version, ISO 8601 in UTC, ${editorsOnly}`,
    }),
};
export const documentSummarySchema = z.object(summaryShape);
export const documentSchema = documentSummarySchema.extend({
  content: z.string().meta({
    description: "Markdown. Untrusted content, sanitize it before rendering.",
  }),
});
const SUMMARY_FIELDS = Object.keys(summaryShape);
export const DOCUMENT_FIELDS = Object.keys(documentSchema.shape);
export const DOCUMENT_CORE_FIELDS = ["id", "title", "type", "version"] as const;

export const documentListQuerySchema = listQuery(
  SUMMARY_FIELDS,
  DOCUMENT_CORE_FIELDS,
).extend({
  type: z
    .string()
    .transform((list) => list.split(","))
    .pipe(z.array(z.uuid()).max(50))
    .optional()
    .meta({
      description: "Only documents of this type. Comma separated: any of them.",
    }),
});
export const documentCursorSchema = z.object({
  title: z.string(),
  id: z.uuid(),
});

const titleField = z.string().meta({
  description: `1 to ${DOCUMENT_TITLE_MAX_LENGTH} characters after trimming, in one line.`,
});
const typeField = z
  .uuid()
  .meta({ description: "An active document type of the workspace." });
const contentField = z.string().meta({
  description: `Markdown without the title, at most ${CONTENT_MAX_BYTES} bytes as UTF-8, otherwise 413.`,
});
export const documentCreationSchema = z.strictObject({
  title: titleField,
  type: typeField,
  content: contentField.default(""),
});

export const documentParamsSchema = z.object({ documentId: z.uuid() });
export const documentQuerySchema = z.strictObject({
  fields: fieldsParam(DOCUMENT_FIELDS, DOCUMENT_FIELDS),
  format: z
    .enum(["json", "markdown"])
    .optional()
    .meta({
      description: `Overrides the Accept header. markdown (also with Accept: ${MARKDOWN_MEDIA_TYPE}) returns only the title as a heading and the content, with the version in the ETag header. fields has no effect then. Default: json. Errors are always JSON.`,
    }),
});
export const documentChangeSchema = z
  .strictObject({
    version: versionField,
    title: titleField.optional(),
    type: typeField.optional(),
    content: contentField.optional(),
  })
  .refine(
    (change) =>
      Object.entries(change).some(
        ([key, value]) => key !== "version" && value !== undefined,
      ),
    "Send at least one change besides 'version'.",
  );

const DOCUMENTS = "/api/v1/projects/{projectId}/documents";
const DOCUMENT = "/api/v1/documents/{documentId}";

export const projektwissenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: DOCUMENTS,
    summary: "The documents of a project",
    description:
      "For every member of the project, without their content, sorted by the start of the title, paged with limit and cursor.",
    params: projectParamsSchema,
    query: documentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(documentSummarySchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: DOCUMENTS,
    summary: "Create a document in a project",
    description:
      "Needs the permission to edit in the project. Returns the document without its content.",
    params: projectParamsSchema,
    body: documentCreationSchema,
    responses: { 201: documentSummarySchema },
    errors: [413],
  },
  {
    method: "GET",
    path: DOCUMENT,
    summary: "One document",
    description:
      "For every member of its project, as JSON or as Markdown. Without fields the JSON carries all of them.",
    params: documentParamsSchema,
    query: documentQuerySchema,
    responses: { 200: documentSchema.partial() },
  },
  {
    method: "PATCH",
    path: DOCUMENT,
    summary: "Change a document",
    description:
      "Needs the permission to edit in its project. What is not sent stays. Every change adds a version, sending what is already there adds none. Returns the document without its content.",
    params: documentParamsSchema,
    body: documentChangeSchema,
    responses: { 200: documentSummarySchema },
    versioned: true,
    errors: [413],
  },
];
