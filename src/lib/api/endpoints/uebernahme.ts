import { z } from "zod";
import {
  IMPORT_FORMAT_VERSION,
  IMPORT_MAX_BYTES,
  importFormatSchema,
} from "@/lib/import/format";
import { IMPORT_STATUSES } from "@/lib/import/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

const stateShape = {
  id: z.uuid(),
  projectId: z.uuid(),
  status: z.enum(IMPORT_STATUSES).meta({
    description:
      "uploaded: waits for the mapping. previewing: the preview is being made. previewed: the preview is complete. failed: the preview could not be made.",
  }),
  taskCount: z.int().meta({ description: "Number of uploaded tasks." }),
  commentCount: z.int().meta({ description: "Number of uploaded comments." }),
  version: z.int().meta({
    description: "Needed to discard it. Counts every change of the status too.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  expiresAt: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. An import that is not executed by then is deleted with everything uploaded.",
  }),
};
/** The answer to a write. It is stored for repetitions, so it carries nothing that was uploaded. */
export const importStateSchema = z.object(stateShape);
export const importSchema = z.object({
  ...stateShape,
  source: z.string().meta({ description: "As uploaded. Untrusted content." }),
});
export const IMPORT_FIELDS = Object.keys(importSchema.shape);
export const IMPORT_CORE_FIELDS = [
  "id",
  "source",
  "status",
  "taskCount",
  "version",
] as const;

export const importListQuerySchema = listQuery(
  IMPORT_FIELDS,
  IMPORT_CORE_FIELDS,
);
export const importCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const importParamsSchema = z.object({ importId: z.uuid() });

const IMPORTS = "/api/v1/projects/{projectId}/imports";
const IMPORT = "/api/v1/imports/{importId}";
const ownOnly =
  "An import is only visible to whoever uploaded it, with the same token or in person, and only while the account may edit in the project.";

export const uebernahmeEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: IMPORTS,
    summary: "The own imports into a project",
    description: `Needs the permission to edit in the project. ${ownOnly} The last one comes first.`,
    params: projectParamsSchema,
    query: importListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(importSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "POST",
    path: IMPORTS,
    summary: "Upload tasks for an import into a project",
    description: `Needs the permission to edit in the project. Creates no task: the upload is kept for the mapping of its values and the preview. The body is the open import format in version ${IMPORT_FORMAT_VERSION}, another version answers 422 unsupported_format_version. Beyond ${IMPORT_MAX_BYTES / 1024 / 1024} MiB the answer is 413. What is not executed in time is deleted, see expiresAt.`,
    params: projectParamsSchema,
    body: importFormatSchema,
    responses: { 201: importStateSchema },
    errors: [413],
  },
  {
    method: "GET",
    path: IMPORT,
    summary: "Where an import stands",
    description: ownOnly,
    params: importParamsSchema,
    responses: { 200: importSchema },
  },
  {
    method: "DELETE",
    path: IMPORT,
    summary: "Discard an import",
    description: `Deletes it with everything uploaded. ${ownOnly}`,
    params: importParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
];
