import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { MAX_ENTRY_FILES } from "@/lib/fields/value";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import {
  baseEntryFileSchema,
  baseEntryParamsSchema,
  filesBeside,
} from "./base-entries";
import { FILE_UPLOAD, fileCreationQuerySchema } from "./dateien";

/** Files attached to an entry of a base and uploads for it, part of the area of the bases. */

const FIELDS = Object.keys(baseEntryFileSchema.shape);
export const baseEntryFileListQuerySchema = listQuery(FIELDS, FIELDS);
export const baseEntryFileCursorSchema = z.object({
  position: z.int(),
  id: z.uuid(),
});
export const baseEntryAttachmentSchema = z.strictObject({
  file: z.uuid().meta({
    description:
      "Id of a file in any place of the workspace that the account sees.",
  }),
});
export const baseEntryAttachmentParamsSchema = baseEntryParamsSchema.extend({
  fileId: z.uuid(),
});
export const baseEntryUploadQuerySchema = fileCreationQuerySchema.extend({
  field: z.uuid().optional().meta({
    description:
      "Id of a field of type file of the table, whose value the file joins behind all others. Without it the file is attached to the entry itself.",
  }),
});

const ENTRY = "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}";
const ATTACHMENTS = `${ENTRY}/attachments`;
const RIGHTS = `Needs the permission to edit in the base. An archived base answers 409 base_archived. ${BASE_NOT_PROTECTED}`;
const UNCHANGED =
  "The entry and its version stay as they are, the changes of the workspace name it as base_entry_files.";
const LIMIT = `409 when there are ${MAX_ENTRY_FILES} files already.`;

export const baseEntryFileEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: ATTACHMENTS,
    summary: "The attachments of an entry",
    description:
      "For everybody who may see the base: the files attached to the entry itself, in the order they were attached, as far as the account sees them. Those in its fields are part of the entry. The content of each is at /api/v1/files/{fileId}/content.",
    params: baseEntryParamsSchema,
    query: baseEntryFileListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseEntryFileSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
        ...filesBeside,
      }),
    },
  },
  {
    method: "POST",
    path: ATTACHMENTS,
    summary: "Attach an existing file to an entry",
    operationKey: true,
    description: `${RIGHTS} The file stays where it is, and its place goes on deciding who sees it: attaching gives nobody access. ${UNCHANGED} 201 for a new attachment, 200 when the file is attached already, 404 for a file that the account does not see, ${LIMIT}`,
    params: baseEntryParamsSchema,
    body: baseEntryAttachmentSchema,
    responses: { 200: baseEntryFileSchema, 201: baseEntryFileSchema },
    errors: [409],
    batch: async () =>
      (
        await import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/attachments/route")
      ).POST,
  },
  {
    method: "DELETE",
    path: `${ATTACHMENTS}/{fileId}`,
    summary: "Detach a file from an entry",
    operationKey: true,
    description: `${RIGHTS} Ends the attachment, the file stays in its place. ${UNCHANGED}`,
    params: baseEntryAttachmentParamsSchema,
    responses: { 204: null },
    errors: [409],
    batch: async () =>
      (
        await import("@/app/api/v1/bases/[baseId]/tables/[tableId]/entries/[entryId]/attachments/[fileId]/route")
      ).DELETE,
  },
  {
    method: "POST",
    path: `${ENTRY}/files`,
    summary: "Upload a file for an entry",
    operationKey: true,
    description: `${RIGHTS} The file comes to the top of the base, and the entry gets it as an attachment, or with field as part of a value. When one of the two is not possible, neither happens. In a field it adds to what others have changed, so it needs no version, but the entry gets a new one. ${LIMIT} ${FILE_UPLOAD}`,
    params: baseEntryParamsSchema,
    query: baseEntryUploadQuerySchema,
    body: "binary",
    responses: { 201: baseEntryFileSchema },
    errors: [409, 413, 507],
  },
];
