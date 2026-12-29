import { z } from "zod";
import { FILE_MOVE_MAX_ITEMS } from "@/lib/files/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { findingSchema, scanStatusSchema } from "./aufgaben";
import {
  fileMovePreviewSchema,
  fileTargetShape,
  ONE_FILE_TARGET,
} from "./dateiablage";
import { fileSchema } from "./dateien";
import {
  countTargets,
  nextCursor,
  teamspaceParamsSchema,
  trashedPageShape,
} from "./projektwissen";
import { personalParamsSchema } from "./persoenlich";
import { baseParamsSchema, projectParamsSchema } from "./zugriff";

const { deletedAt, deletedOn, deletedBy } = trashedPageShape;

const restorableUntil = z.string().nullable().meta({
  description:
    "ISO 8601 in UTC. After that the file is deleted for good. null when the workspace keeps its trash without an end.",
});
const trashedFileShape = {
  id: z.uuid(),
  name: z.string(),
  size: fileSchema.shape.size,
  contentType: fileSchema.shape.contentType,
  scanStatus: scanStatusSchema,
  finding: findingSchema,
  folderId: z.uuid().nullable().meta({
    description:
      "The folder it returns to, null for the top of its place, also when the folder is gone.",
  }),
  deletedAt,
  deletedOn,
  deletedBy,
  restorableUntil: restorableUntil.meta({
    description:
      "ISO 8601 in UTC. After that the file is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  version: fileSchema.shape.version,
};
const TRASHED_FILE_FIELDS = Object.keys(trashedFileShape);
export const fileTrashListQuerySchema = listQuery(
  TRASHED_FILE_FIELDS,
  TRASHED_FILE_FIELDS,
);
export const FILE_TRASH_RESPONSE_FIELDS = TRASHED_FILE_FIELDS;
export const fileTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});

const files = z
  .array(z.uuid())
  .min(1)
  .max(FILE_MOVE_MAX_ITEMS)
  .meta({ description: "Ids of files, all or none." });
export const fileDeletionSchema = z.strictObject({ files });
export const fileRestorationSchema = z
  .strictObject({ files, ...fileTargetShape })
  .refine((targets) => countTargets(targets) <= 1, ONE_FILE_TARGET);

export const fileDeletionPreviewSchema = z.object({
  files: z.int(),
  usages: fileMovePreviewSchema.shape.usages.meta({
    description:
      "The first of the pages and tasks that use the files. They keep pointing to them, but show nothing of them while they are in the trash.",
  }),
  restorableUntil: restorableUntil.meta({
    description:
      "Until when they could be restored, ISO 8601 in UTC. null when the workspace keeps its trash without an end.",
  }),
});
export const filesDeletedSchema = z.object({
  data: z.array(z.object(trashedFileShape)),
});
export const filesRestoredSchema = z.object({
  data: z.array(
    z.object({
      id: z.uuid(),
      name: z.string(),
      projectId: fileSchema.shape.projectId,
      teamspaceId: fileSchema.shape.teamspaceId,
      personalId: fileSchema.shape.personalId,
      baseId: fileSchema.shape.baseId,
      folderId: z.uuid().nullable(),
    }),
  ),
});
export const fileRestorationPreviewSchema = z.object({
  files: z.int(),
  newReaders: fileMovePreviewSchema.shape.newReaders.meta({
    description:
      "Members of the target who do not see one of the places the files were deleted in.",
  }),
  losesAccess: fileMovePreviewSchema.shape.losesAccess.meta({
    description:
      "Whether somebody who sees one of the places the files were deleted in does not see the target.",
  }),
  usages: fileMovePreviewSchema.shape.usages.meta({
    description:
      "The first of the pages and tasks that show the files again, to whoever sees the place of the files.",
  }),
});

const EDIT = "Needs the permission to edit in the place.";
const ARCHIVED_BASE = "409 in an archived base, whose files are only read.";
const DELETE = "/api/v1/files/delete";
const RESTORE = "/api/v1/files/restore";
const RESTORE_RULES =
  "Without projectId, teamspaceId, personalId and baseId each file returns to its place and folder, or to the top of the place when the folder is gone. With another place the rules are those of a move there: the permission to edit in both, the same workspace, 403 copy_only when the files go into or out of a personal area and the account does not manage the place they were in, 409 for an archived one and file_attached when a task that is not in the target project has one of the files attached; to detach it, restore the file in its own place first. The files then lie at its top. 404 when one of them is not in the trash of a place the account may edit in.";

const trash = (
  place: "project" | "teamspace" | "personal area" | "base",
  path: string,
  params: Endpoint["params"],
): Endpoint => ({
  method: "GET",
  path: `${path}/trash/files`,
  summary: `The deleted files of a ${place}`,
  description: `${EDIT} The last deleted file comes first. The workspace sets how long a file stays, 30 days unless changed. A file that the malware scan has not released or has blocked is only in the list of whoever uploaded it.`,
  params,
  query: fileTrashListQuerySchema,
  responses: {
    200: z.object({
      data: z.array(z.object(trashedFileShape).partial()),
      nextCursor,
    }),
  },
});

export const dateipapierkorbEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: DELETE,
    right: "delete",
    summary: "Move files to the trash",
    description: `${EDIT} ${ARCHIVED_BASE} Until restorableUntil they can be restored with all versions, meanwhile only the trash of the place shows them. Attachments and pages that show them stay as they are, but show nothing of them. Counts one change for each file.`,
    body: fileDeletionSchema,
    responses: { 200: filesDeletedSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${DELETE}/preview`,
    summary: "What deleting files would do",
    description:
      "Where they are used and until when they could be restored. Changes nothing and is refused like the deletion.",
    body: fileDeletionSchema,
    storesNothing: true,
    responses: { 200: fileDeletionPreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: RESTORE,
    summary: "Restore files from the trash",
    description: `Brings them back with all versions, and what points to them shows them again. One that the malware scan has blocked stays blocked. ${ARCHIVED_BASE} ${RESTORE_RULES} Counts one change for each file.`,
    body: fileRestorationSchema,
    responses: { 200: filesRestoredSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${RESTORE}/preview`,
    summary: "What restoring files would do",
    description: `Who gets access, whether somebody loses it and where the files are used. Changes nothing and is refused like the restoration. ${RESTORE_RULES}`,
    body: fileRestorationSchema,
    storesNothing: true,
    responses: { 200: fileRestorationPreviewSchema },
    errors: [409],
  },
  trash("project", "/api/v1/projects/{projectId}", projectParamsSchema),
  trash("teamspace", "/api/v1/teamspaces/{teamspaceId}", teamspaceParamsSchema),
  trash(
    "personal area",
    "/api/v1/personal-areas/{personalId}",
    personalParamsSchema,
  ),
  trash("base", "/api/v1/bases/{baseId}", baseParamsSchema),
];
