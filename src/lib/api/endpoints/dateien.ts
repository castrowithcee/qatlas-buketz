import { z } from "zod";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import type { Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

const editorsOnly =
  "null unless the account may edit in the project, because only then it may see who worked when.";
export const fileSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z.string().meta({
    description: "As uploaded. Untrusted, never use it as a path unchecked.",
  }),
  contentType: z.string().meta({
    description:
      "Determined by the server from the content, application/octet-stream when it is not clearly a known type.",
  }),
  size: z.int().meta({ description: "In bytes." }),
  sha256: z
    .string()
    .meta({ description: "Checksum of the content, lowercase hex." }),
  version: z
    .int()
    .meta({ description: "The current version, needed to add a new one." }),
  updatedOn: z.string().meta({
    description: "Date of the current version in UTC, YYYY-MM-DD.",
  }),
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
});
export const FILE_FIELDS = Object.keys(fileSchema.shape);
export const FILE_CORE_FIELDS = [
  "id",
  "name",
  "contentType",
  "size",
  "version",
] as const;

export const fileListQuerySchema = listQuery(FILE_FIELDS, FILE_CORE_FIELDS);
export const fileCursorSchema = z.object({ name: z.string(), id: z.uuid() });

const nameParam = z.string().meta({
  description: `Name of the file with its extension, percent-encoded UTF-8. 1 to ${FILE_NAME_MAX_LENGTH} characters after trimming, without slash, backslash and control characters.`,
});
export const fileCreationQuerySchema = z.strictObject({ name: nameParam });
export const fileVersionQuerySchema = z.strictObject({
  name: nameParam.optional(),
});

export const fileParamsSchema = z.object({ fileId: z.uuid() });
export const fileQuerySchema = z.strictObject({
  fields: fieldsParam(FILE_FIELDS, FILE_FIELDS),
});
export const fileContentQuerySchema = z.strictObject({
  disposition: z.enum(["attachment", "inline"]).default("attachment").meta({
    description:
      "inline asks for a preview in the browser. It is granted for PNG, JPEG, GIF and WebP only, everything else stays an attachment. Default: attachment.",
  }),
});

const FILES = "/api/v1/projects/{projectId}/files";
const FILE = "/api/v1/files/{fileId}";
const upload =
  "The body is the content itself, neither a form nor encoded; its Content-Type is ignored. Beyond the size limit of the instance (100 MiB unless configured otherwise) the answer is 413 and nothing is kept. A repetition with the same Idempotency-Key has to send the content again and gets the first answer.";

export const dateienEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: FILES,
    summary: "The files of a project",
    description:
      "For every member of the project, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: projectParamsSchema,
    query: fileListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(fileSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: FILES,
    summary: "Upload a file into a project",
    description: `Needs the permission to edit in the project. ${upload}`,
    params: projectParamsSchema,
    query: fileCreationQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    errors: [413],
  },
  {
    method: "GET",
    path: FILE,
    summary: "One file without its content",
    description:
      "For every member of its project. Without fields the answer carries all of them.",
    params: fileParamsSchema,
    query: fileQuerySchema,
    responses: { 200: fileSchema.partial() },
  },
  {
    method: "GET",
    path: `${FILE}/content`,
    summary: "The content of a file",
    description:
      "For every member of its project, the current version with its number in the ETag header. Content-Type is the type the server determined.",
    params: fileParamsSchema,
    query: fileContentQuerySchema,
    responses: { 200: "binary" },
  },
  {
    method: "POST",
    path: `${FILE}/versions`,
    summary: "Upload a new version of a file",
    description: `Needs the permission to edit in its project. The id stays, and so does the name unless another one is given. ${upload}`,
    params: fileParamsSchema,
    query: fileVersionQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    versioned: true,
    errors: [413],
  },
];
