import { z } from "zod";
import { FILE_NAME_MAX_LENGTH } from "@/lib/files/rules";
import type { Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import {
  attachmentShape,
  findingSchema,
  placementParamsSchema,
  scanStatusSchema,
  taskParamsSchema,
} from "./aufgaben";
import { teamspaceParamsSchema } from "./projektwissen";
import { baseParamsSchema, projectParamsSchema } from "./zugriff";

export const historyOnly =
  "null unless the account may see the history in the place, because only then it may see who worked when. Also null for what was done in another place that somebody moved it out of without the permission to see the history there, unless the account may see it in that place too.";
export const fileSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid().nullable().meta({
    description: "The project the file lies in, null when it lies elsewhere.",
  }),
  teamspaceId: z.uuid().nullable().meta({
    description: "The teamspace the file lies in, null when it lies elsewhere.",
  }),
  personalId: z.uuid().nullable().meta({
    description:
      "The personal area the file lies in, null when it lies elsewhere.",
  }),
  baseId: z.uuid().nullable().meta({
    description: "The base the file lies in, null when it lies elsewhere.",
  }),
  folderId: z.uuid().nullable().meta({
    description: "The folder the file lies in, null at the top of its place.",
  }),
  name: z.string().meta({
    description:
      "As uploaded or renamed. Untrusted, never use it as a path unchecked.",
  }),
  contentType: z.string().meta({
    description:
      "Determined by the server from the content, application/octet-stream when it is not clearly a known type.",
  }),
  size: z.int().meta({ description: "In bytes." }),
  sha256: z
    .string()
    .meta({ description: "Checksum of the content, lowercase hex." }),
  version: z.int().meta({
    description:
      "The current version, needed to add a new one. A new one gets a higher number, not always the next.",
  }),
  scanStatus: scanStatusSchema,
  finding: findingSchema,
  updatedOn: z.string().meta({
    description: "Date of the current version in UTC, YYYY-MM-DD.",
  }),
  createdBy: z
    .uuid()
    .nullable()
    .meta({ description: `Account id, ${historyOnly}` }),
  createdByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token it was created with, if any. ${historyOnly}`,
    }),
  createdByGuest: z
    .string()
    .nullable()
    .meta({
      description: `Name that a guest of a board gave themselves, who has no account and proves nothing. Empty once the board is gone for good, null when it was no guest. ${historyOnly}`,
    }),
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
  updatedBy: z
    .uuid()
    .nullable()
    .meta({
      description: `Account id of the current version, ${historyOnly}`,
    }),
  updatedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token of the current version, if any. ${historyOnly}`,
    }),
  updatedByGuest: z
    .string()
    .nullable()
    .meta({
      description: `The same for the current version. ${historyOnly}`,
    }),
  updatedAt: z
    .string()
    .nullable()
    .meta({
      description: `Time of the current version, ISO 8601 in UTC, ${historyOnly}`,
    }),
});
export const FILE_FIELDS = Object.keys(fileSchema.shape);
export const FILE_CORE_FIELDS = [
  "id",
  "name",
  "contentType",
  "size",
  "version",
  "scanStatus",
] as const;

export const fileListQuerySchema = listQuery(FILE_FIELDS, FILE_CORE_FIELDS);
export const fileCursorSchema = z.object({ name: z.string(), id: z.uuid() });
export const fileSearchQuerySchema = fileListQuerySchema.extend({
  name: z.string().min(1).max(FILE_NAME_MAX_LENGTH).meta({
    description:
      "Part of the file name, whatever the case. %, _ and backslash stand for themselves.",
  }),
});

const nameParam = z.string().meta({
  description: `Name of the file with its extension, percent-encoded UTF-8. 1 to ${FILE_NAME_MAX_LENGTH} characters after trimming, without slash, backslash and control characters.`,
});
export const fileCreationQuerySchema = z.strictObject({ name: nameParam });
export const placeFileCreationQuerySchema = fileCreationQuerySchema.extend({
  folder: z.uuid().optional().meta({
    description:
      "Id of a folder of the place for the file, without it the top. If the folder is gone or elsewhere once the content has arrived, the file comes to the top.",
  }),
});
export const fileVersionQuerySchema = z.strictObject({
  name: nameParam.optional(),
});

export const fileParamsSchema = z.object({ fileId: z.uuid() });
export const fileRestorationParamsSchema = fileParamsSchema.extend({
  number: z.coerce.number().int().min(1).max(2_147_483_647),
});
export const fileQuerySchema = z.strictObject({
  fields: fieldsParam(FILE_FIELDS, FILE_FIELDS),
});
export const fileContentQuerySchema = z.strictObject({
  disposition: z.enum(["attachment", "inline"]).default("attachment").meta({
    description:
      "inline asks for a preview in the browser. It is granted for PNG, JPEG, GIF and WebP and for MP4, WebM, Ogg, MP3 and WAV audio and video only, everything else stays an attachment. Default: attachment.",
  }),
  purpose: z.enum(["open", "thumbnail"]).default("open").meta({
    description:
      "thumbnail for a small picture in a list, which does not count as opening the file. Default: open.",
  }),
});

export const fileUsageSchema = z.object({
  kind: z.enum(["board", "entry", "page", "task"]),
  id: z.uuid(),
  title: z.string().meta({
    description:
      "For a board its name, for an entry of a base the value of its first field, empty without one.",
  }),
  shortId: z.string().nullable().meta({
    description: "Of a task its short id, such as WEB-12. null for others.",
  }),
  placeKind: z.enum(["project", "teamspace", "personal", "base"]),
  placeId: z.uuid().meta({
    description:
      "Where the page, board or entry lies; for a task the project of the attachment.",
  }),
  placeName: z.string(),
  tableId: z.uuid().nullable().meta({
    description: "The table of an entry, null for everything else.",
  }),
});
export const FILE_USAGE_FIELDS = Object.keys(fileUsageSchema.shape);
export const fileUsageListQuerySchema = listQuery(
  FILE_USAGE_FIELDS,
  FILE_USAGE_FIELDS,
);
export const fileUsageCursorSchema = fileUsageSchema.pick({
  kind: true,
  id: true,
});

export const attachmentSchema = z.object({
  ...attachmentShape,
  task: z.uuid().meta({ description: "Id of the task." }),
});
export const ATTACHMENT_FIELDS = Object.keys(attachmentSchema.shape);
export const ATTACHMENT_CORE_FIELDS = [
  "id",
  "file",
  "name",
  "contentType",
  "size",
  "scanStatus",
  "attachedBy",
] as const;
export const attachmentListQuerySchema = listQuery(
  ATTACHMENT_FIELDS,
  ATTACHMENT_CORE_FIELDS,
);
export const attachmentParamsSchema = z.object({ attachmentId: z.uuid() });
export const attachmentCreationSchema = z.strictObject({
  file: z.uuid().meta({
    description: "Id of a file that lies in a project of the task.",
  }),
});

const FILES = "/api/v1/projects/{projectId}/files";
const TEAMSPACE_FILES = "/api/v1/teamspaces/{teamspaceId}/files";
const BASE_FILES = "/api/v1/bases/{baseId}/files";
const FILE = "/api/v1/files/{fileId}";
export const filePageSchema = z.object({
  data: z.array(fileSchema.partial()),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});
export const FILE_SEARCH =
  "Only the files whose name contains name, otherwise like the list: sorted by the start of the name, paged with limit and cursor.";

export const FILE_UPLOAD_BODY =
  "The body is the content itself, neither a form nor encoded; its Content-Type is ignored. Beyond the size limit of the instance (100 MiB unless configured otherwise) the answer is 413 and nothing is kept. 507 when the workspace has reached the limit of its storage, then nothing is kept either. A repetition with the same Idempotency-Key has to send the content again and gets the first answer.";
export const FILE_UPLOAD = `${FILE_UPLOAD_BODY} The file is scanned for malware first: until then only the account that uploaded it sees it, with the scanStatus pending, and everybody else the version before or nothing. The changes of the workspace name the file once it is released, and to that account alone when it is blocked.`;

const ATTACHMENTS = "/api/v1/tasks/{taskId}/attachments";
const ATTACHMENT = "/api/v1/attachments/{attachmentId}";
const ATTACHMENT_RIGHTS =
  "Needs the permission to edit in the project of the file and at the task. The version of the task stays, the changes of the workspace name the attachment in that project as task_attachment.";

export const dateienEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: FILES,
    summary: "The files of a project",
    description:
      "For every member of the project, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: projectParamsSchema,
    query: fileListQuerySchema,
    responses: { 200: filePageSchema },
  },
  {
    method: "GET",
    path: `${FILES}/search`,
    summary: "Search the files of a project by name",
    description: `For every member of the project. ${FILE_SEARCH}`,
    params: projectParamsSchema,
    query: fileSearchQuerySchema,
    limit: "search",
    responses: { 200: filePageSchema },
  },
  {
    method: "POST",
    path: FILES,
    summary: "Upload a file into a project",
    description: `Needs the permission to edit in the project. ${FILE_UPLOAD}`,
    params: projectParamsSchema,
    query: placeFileCreationQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    errors: [413, 507],
  },
  {
    method: "GET",
    path: TEAMSPACE_FILES,
    summary: "The files of a teamspace",
    description:
      "For everybody who may see the teamspace, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: teamspaceParamsSchema,
    query: fileListQuerySchema,
    responses: { 200: filePageSchema },
  },
  {
    method: "GET",
    path: `${TEAMSPACE_FILES}/search`,
    summary: "Search the files of a teamspace by name",
    description: `For everybody who may see the teamspace. ${FILE_SEARCH}`,
    params: teamspaceParamsSchema,
    query: fileSearchQuerySchema,
    limit: "search",
    responses: { 200: filePageSchema },
  },
  {
    method: "POST",
    path: TEAMSPACE_FILES,
    summary: "Upload a file into a teamspace",
    description: `Needs the permission to edit in the teamspace. An archived one takes no file and answers 409. ${FILE_UPLOAD}`,
    params: teamspaceParamsSchema,
    query: placeFileCreationQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    errors: [409, 413, 507],
  },
  {
    method: "GET",
    path: BASE_FILES,
    summary: "The files of a base",
    description:
      "For everybody who may see the base, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: baseParamsSchema,
    query: fileListQuerySchema,
    responses: { 200: filePageSchema },
  },
  {
    method: "GET",
    path: `${BASE_FILES}/search`,
    summary: "Search the files of a base by name",
    description: `For everybody who may see the base. ${FILE_SEARCH}`,
    params: baseParamsSchema,
    query: fileSearchQuerySchema,
    limit: "search",
    responses: { 200: filePageSchema },
  },
  {
    method: "POST",
    path: BASE_FILES,
    summary: "Upload a file into a base",
    description: `Needs the permission to edit in the base. The file is no import, and no entry changes. An archived base only lets its files be read: it answers 409 to this and to every other change of a file or folder in it. ${FILE_UPLOAD}`,
    params: baseParamsSchema,
    query: placeFileCreationQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    errors: [409, 413, 507],
  },
  {
    method: "GET",
    path: FILE,
    summary: "One file without its content",
    description:
      "For everybody who may see its place. Without fields the answer carries all of them. A file of the chat answers 404 here, its message tells of it.",
    params: fileParamsSchema,
    query: fileQuerySchema,
    responses: { 200: fileSchema.partial() },
  },
  {
    method: "GET",
    path: `${FILE}/content`,
    summary: "The content of a file",
    description:
      "For everybody who may see its place, of a file of the chat for everybody who may read its message, the current version with its number in the ETag header. Content-Type is the type the server determined. A Range header with one range of bytes answers 206 with that part, or 416 when it lies beyond the content. A blocked file answers 403 file_blocked.",
    params: fileParamsSchema,
    query: fileContentQuerySchema,
    responses: { 200: "binary" },
  },
  {
    method: "GET",
    path: `${FILE}/usages`,
    summary: "Where a file is used",
    description:
      "For everybody who may see the file: the tasks it is attached to, the entries of bases that have it attached or in a field, the pages that show it and the boards that show it or link to it, each once and as far as the account sees them. Sorted by kind and id, paged with limit and cursor. A usage gives no access: of the others only the number is told, in hidden, on the first page, without pages and boards in personal areas. Deleted ones are left out until they are restored. Pages and boards follow a change of their content after a few seconds.",
    params: fileParamsSchema,
    query: fileUsageListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(fileUsageSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
        hidden: z.int().optional().meta({
          description:
            "Only on the first page: usages the account does not see. Nothing else is told about them.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: `${FILE}/versions`,
    summary: "Upload a new version of a file",
    description: `Needs the permission to edit in its place, an archived teamspace or base answers 409. The id stays, and so does the name unless another one is given. ${FILE_UPLOAD}`,
    params: fileParamsSchema,
    query: fileVersionQuerySchema,
    body: "binary",
    responses: { 201: fileSchema },
    versioned: true,
    errors: [413, 507],
  },
  {
    method: "POST",
    path: `${FILE}/versions/{number}/restore`,
    summary: "Restore an earlier version of a file",
    description:
      "Needs the permission to edit in its place, an archived teamspace or base answers 409. The content of the released version {number} becomes a new version, which is scanned like an upload; the name stays. If-Match names the current version.",
    params: fileRestorationParamsSchema,
    responses: { 201: fileSchema },
    versioned: true,
    errors: [409, 413, 507],
  },
  {
    method: "GET",
    path: ATTACHMENTS,
    summary: "The attachments of a task",
    description:
      "The files attached to the task, as far as the account sees the project they lie in, without their content. Sorted by the start of the file name, paged with limit and cursor.",
    params: taskParamsSchema,
    query: attachmentListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(attachmentSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: ATTACHMENTS,
    summary: "Attach an existing file to a task",
    description: `The file has to lie in a project of the task and stays there. ${ATTACHMENT_RIGHTS} 201 with the new attachment, 200 with the existing one when the file is attached already.`,
    params: taskParamsSchema,
    body: attachmentCreationSchema,
    responses: { 200: attachmentSchema, 201: attachmentSchema },
    batch: async () =>
      (await import("@/app/api/v1/tasks/[taskId]/attachments/route")).POST,
  },
  {
    method: "POST",
    path: "/api/v1/tasks/{taskId}/projects/{projectId}/attachments",
    summary: "Upload a file and attach it to a task",
    description: `The file comes into the project {projectId}, which the task has to be in. Only who sees that project sees the file and its attachment. When one of the two is not possible, neither exists. ${ATTACHMENT_RIGHTS} ${FILE_UPLOAD}`,
    params: placementParamsSchema,
    query: fileCreationQuerySchema,
    body: "binary",
    responses: { 201: attachmentSchema },
    errors: [413, 507],
  },
  {
    method: "GET",
    path: ATTACHMENT,
    summary: "One attachment",
    description: "For every member of the project the file lies in.",
    params: attachmentParamsSchema,
    responses: { 200: attachmentSchema },
  },
  {
    method: "DELETE",
    path: ATTACHMENT,
    summary: "Detach a file from its task",
    description: `Ends the attachment, the file stays in its project. ${ATTACHMENT_RIGHTS}`,
    params: attachmentParamsSchema,
    responses: { 204: null },
    batch: async () =>
      (await import("@/app/api/v1/attachments/[attachmentId]/route")).DELETE,
  },
];
