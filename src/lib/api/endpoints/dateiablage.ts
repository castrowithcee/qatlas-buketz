import { z } from "zod";
import {
  FILE_MOVE_MAX_ITEMS,
  FILE_MOVE_MAX_TOTAL,
  FILE_NAME_MAX_LENGTH,
  FOLDER_COUNTED_ENTRIES,
  FOLDER_MAX_DEPTH,
} from "@/lib/files/rules";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { findingSchema, scanStatusSchema } from "./aufgaben";
import {
  fileParamsSchema,
  fileSchema,
  fileUsageSchema,
  historyOnly,
} from "./dateien";
import {
  countTargets,
  LEAVES_AREA,
  pagePlacePreviewSchema,
  targetShape,
  teamspaceParamsSchema,
} from "./projektwissen";
import { personalParamsSchema } from "./persoenlich";
import {
  baseParamsSchema,
  projectParamsSchema,
  workspaceParamsSchema,
} from "./zugriff";

const NAME_RULE = `1 to ${FILE_NAME_MAX_LENGTH} characters after trimming, without slash, backslash and control characters.`;
const placeIds = {
  projectId: z.uuid().nullable().meta({
    description: "The project it lies in, null in another kind of place.",
  }),
  teamspaceId: z.uuid().nullable().meta({
    description: "The teamspace it lies in, null in another kind of place.",
  }),
  personalId: z.uuid().nullable().meta({
    description: "The personal area it lies in, null in another kind of place.",
  }),
  baseId: z.uuid().nullable().meta({
    description: "The base it lies in, null in another kind of place.",
  }),
};
const beforeName = z
  .object({ name: z.string() })
  .meta({ description: "The former name, for taking it back." });

export const fileFolderSchema = z.object({
  id: z.uuid(),
  ...placeIds,
  parentId: z.uuid().nullable().meta({
    description: "The folder it lies in, null at the top of the place.",
  }),
  name: z.string(),
  version: z.int().meta({
    description: "Raised by every change of name, parent or place.",
  }),
  path: z.array(z.object({ id: z.uuid(), name: z.string() })).meta({
    description: "The folders it lies in, the outermost first.",
  }),
});
export const fileFolderParamsSchema = z.object({ folderId: z.uuid() });
export const fileFolderCreationSchema = z.strictObject({
  name: z.string().meta({ description: NAME_RULE }),
  parentId: z.uuid().nullable().optional().meta({
    description: "A folder of the same place. Without it the top.",
  }),
});
export const fileFolderChangeSchema = z.strictObject({
  version: versionField,
  name: z.string().meta({ description: NAME_RULE }),
});

export const fileChangeSchema = z.strictObject({
  name: z.string().meta({ description: NAME_RULE }),
  currentName: z.string().meta({
    description:
      "The name this change is based on, as the API gives it. If the file has another one by now, the answer is 409.",
  }),
});

const FILE_ONLY = "null for a folder.";
export const fileEntrySchema = z.object({
  kind: z.enum(["folder", "file"]),
  id: z.uuid(),
  name: z.string(),
  ...placeIds,
  placeName: z.string(),
  folderId: z.uuid().nullable().meta({
    description: "The folder it lies in, null at the top of the place.",
  }),
  version: z.int().meta({
    description: "Of the folder, or the current version of the file.",
  }),
  entries: z
    .int()
    .nullable()
    .meta({
      description: `How many files and folders lie directly in the folder, ${FOLDER_COUNTED_ENTRIES} for as many or more. null for a file.`,
    }),
  size: z
    .int()
    .nullable()
    .meta({ description: `In bytes, ${FILE_ONLY}` }),
  contentType: z
    .string()
    .nullable()
    .meta({ description: `As of the file itself, ${FILE_ONLY}` }),
  scanStatus: scanStatusSchema.nullable(),
  finding: findingSchema,
  addedOn: z.string().meta({ description: "Date in UTC, YYYY-MM-DD." }),
  addedBy: z
    .object({ id: z.uuid(), name: z.string() })
    .nullable()
    .meta({ description: `Who created or uploaded it. ${historyOnly}` }),
  addedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token it was added with, if any. ${historyOnly}`,
    }),
  addedByGuest: z
    .string()
    .nullable()
    .meta({
      description: `Name that a guest of a board gave themselves, who has no account and proves nothing. Empty once the board is gone for good, null when it was no guest. ${historyOnly}`,
    }),
  addedAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
});
export const FILE_ENTRY_FIELDS = Object.keys(fileEntrySchema.shape);
export const FILE_ENTRY_CORE_FIELDS = [
  "kind",
  "id",
  "name",
  "projectId",
  "teamspaceId",
  "personalId",
  "baseId",
  "entries",
  "size",
  "scanStatus",
] as const;
const PLACES_MAX = 50;
export const fileEntryListQuerySchema = listQuery(
  FILE_ENTRY_FIELDS,
  FILE_ENTRY_CORE_FIELDS,
).extend({
  folder: z.uuid().optional().meta({
    description:
      "What lies in this folder. Without it what lies at the top of the places.",
  }),
  place: z
    .string()
    .transform((value) => value.split(","))
    .pipe(z.array(z.uuid()).max(PLACES_MAX))
    .optional()
    .meta({
      description: `Only in these projects, teamspaces, personal areas and bases: up to ${PLACES_MAX} ids, comma separated. One that the account does not see finds nothing.`,
    }),
  kind: z
    .enum(["folder", "file"])
    .optional()
    .meta({ description: "Only folders or only files." }),
});
export const fileEntryCursorSchema = z.object({
  kind: z.enum(["folder", "file"]),
  // Postgres takes no NUL.
  name: z.string().refine((name) => !name.includes("\0")),
  id: z.uuid(),
});

const idList = (what: string) =>
  z
    .array(z.uuid())
    .max(FILE_MOVE_MAX_ITEMS)
    .default([])
    .meta({ description: `Ids of ${what}.` });
/** The place of a file, for which other than for a page a base can be named. */
export const fileTargetShape = {
  ...targetShape,
  baseId: z.uuid().optional().meta({ description: "The target base." }),
};
export const ONE_FILE_TARGET =
  "Send one of 'projectId', 'teamspaceId', 'personalId' and 'baseId'.";
const oneTarget = (targets: Parameters<typeof countTargets>[0]) =>
  countTargets(targets) === 1;
const locationShape = {
  ...fileTargetShape,
  folderId: z.uuid().nullable().default(null).meta({
    description: "A folder of that place, null for its top.",
  }),
};
const someItems = ({ files, folders }: Record<"files" | "folders", string[]>) =>
  files.length + folders.length > 0 &&
  files.length + folders.length <= FILE_MOVE_MAX_ITEMS;
const SOME_ITEMS = `Send 1 to ${FILE_MOVE_MAX_ITEMS} files and folders.`;
export const fileMoveSchema = z
  .strictObject({
    files: idList("files"),
    folders: idList("folders, which take along what is in them"),
    ...locationShape,
    from: z
      .strictObject({
        projectId: z.uuid().optional(),
        teamspaceId: z.uuid().optional(),
        personalId: z.uuid().optional(),
        baseId: z.uuid().optional(),
        folderId: z.uuid().nullable().default(null),
      })
      .refine(oneTarget, ONE_FILE_TARGET)
      .optional()
      .meta({
        description:
          "Moves them only if all still lie directly there, otherwise 409. For taking a move back.",
      }),
  })
  .refine(oneTarget, ONE_FILE_TARGET)
  .refine(someItems, SOME_ITEMS);
export const fileCopySchema = z
  .strictObject({
    files: idList("files"),
    folders: idList("folders, which are copied with what is in them"),
    ...locationShape,
  })
  .refine(oneTarget, ONE_FILE_TARGET)
  .refine(someItems, SOME_ITEMS);
export const filesCopiedSchema = z.object({
  files: z.int().meta({
    description: "How many files were created, those in the folders included.",
  }),
  folders: z.int().meta({ description: "How many folders were created." }),
  skipped: z.int().meta({
    description:
      "How many files were left out, because the virus scan has not released them.",
  }),
});
const movingShape = {
  files: z.int().meta({
    description:
      "How many files change their place or folder, those in the folders included.",
  }),
  folders: z.int().meta({
    description:
      "How many folders do. Inside of their place only the named ones count.",
  }),
};
export const fileMovedSchema = z.object({
  ...movingShape,
  moved: z
    .array(
      z.object({
        kind: z.enum(["folder", "file"]),
        id: z.uuid(),
        from: z.object({
          ...placeIds,
          folderId: z.uuid().nullable(),
        }),
      }),
    )
    .meta({
      description: "The named ones with where each was, for the way back.",
    }),
});
export const fileMovePreviewSchema = z.object({
  ...movingShape,
  newReaders: pagePlacePreviewSchema.shape.newReaders.meta({
    description:
      "Members of the target who do not see one of the current places and would see what comes from there.",
  }),
  losesAccess: z.boolean().meta({
    description:
      "Whether somebody who sees one of the current places does not see the target.",
  }),
  usages: z
    .object({
      items: z.array(
        z.object({
          kind: z.enum(["board", "entry", "page", "task"]),
          id: z.uuid(),
          title: z.string(),
          shortId: fileUsageSchema.shape.shortId,
        }),
      ),
      total: z.int(),
      hidden: z.int().meta({
        description:
          "How many more the account does not see. Nothing else is told about them.",
      }),
    })
    .meta({
      description:
        "The first of the boards, entries of bases, pages and tasks that use the files. They go on doing so, for whoever sees the target.",
    }),
});

const FOLDER = "/api/v1/file-folders/{folderId}";
const MOVE = "/api/v1/files/move";
const EDIT =
  "Needs the permission to edit in the place. 409 in an archived base.";
const CHANGES =
  "The changes of the workspace name folders as file_folder in their place.";
const MOVE_RULES = `Needs the permission to edit where they are and in the target, which lies in the same workspace and, when they come from another place, is not archived. ${LEAVES_AREA} What lies in an archived base stays as it is, 409. All or nothing. 409 for a folder that would lie in itself or deeper than ${FOLDER_MAX_DEPTH} folders, for more than ${FILE_MOVE_MAX_TOTAL} files and folders that go to another place, and file_attached when a task that is not in the target project has one of the files attached. The attachments of the others go along.`;

const creation = (
  place: "project" | "teamspace" | "personal area" | "base",
  params: Endpoint["params"],
  path: string,
): Endpoint => ({
  method: "POST",
  path: `${path}/file-folders`,
  summary: `Create a folder for files in a ${place}`,
  description: `Needs the permission to edit in the ${place}. ${place === "personal area" ? "409 for a folder" : "An archived one takes no folder and answers 409, so does a folder"} that would lie deeper than ${FOLDER_MAX_DEPTH} folders. Folders only order: who sees a file follows from its place alone. Several may have the same name. ${CHANGES}`,
  params,
  body: fileFolderCreationSchema,
  responses: { 201: fileFolderSchema },
  errors: [409],
  batch: async () =>
    (
      await (place === "project"
        ? import("@/app/api/v1/projects/[projectId]/file-folders/route")
        : place === "teamspace"
          ? import("@/app/api/v1/teamspaces/[teamspaceId]/file-folders/route")
          : place === "base"
            ? import("@/app/api/v1/bases/[baseId]/file-folders/route")
            : import("@/app/api/v1/personal-areas/[personalId]/file-folders/route"))
    ).POST,
});

export const dateiablageEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/file-entries",
    summary: "The files and folders of a workspace, one level at a time",
    description:
      "Everything the account may see at the top of its projects, teamspaces, personal areas and bases, or in one folder. Folders come first, then files, each sorted by the start of the name, paged with limit and cursor. A file that the malware scan has not released is only in the list of whoever uploaded it.",
    params: workspaceParamsSchema,
    query: fileEntryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(fileEntrySchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  creation("project", projectParamsSchema, "/api/v1/projects/{projectId}"),
  creation(
    "teamspace",
    teamspaceParamsSchema,
    "/api/v1/teamspaces/{teamspaceId}",
  ),
  creation(
    "personal area",
    personalParamsSchema,
    "/api/v1/personal-areas/{personalId}",
  ),
  creation("base", baseParamsSchema, "/api/v1/bases/{baseId}"),
  {
    method: "GET",
    path: FOLDER,
    summary: "One folder",
    description: "For everybody who may see its place.",
    params: fileFolderParamsSchema,
    responses: { 200: fileFolderSchema },
  },
  {
    method: "PATCH",
    path: FOLDER,
    summary: "Rename a folder",
    description: `${EDIT} ${CHANGES}`,
    params: fileFolderParamsSchema,
    body: fileFolderChangeSchema,
    responses: { 200: fileFolderSchema.extend({ before: beforeName }) },
    versioned: true,
    errors: [409],
    batch: async () =>
      (await import("@/app/api/v1/file-folders/[folderId]/route")).PATCH,
  },
  {
    method: "DELETE",
    path: FOLDER,
    right: "delete",
    summary: "Delete an empty folder",
    description: `${EDIT} For good, there is no trash for folders. 409 when it holds a file or folder. Returns the folder as it was, to create one like it again. ${CHANGES}`,
    params: fileFolderParamsSchema,
    responses: { 200: fileFolderSchema },
    errors: [409],
    batch: async () =>
      (await import("@/app/api/v1/file-folders/[folderId]/route")).DELETE,
  },
  {
    method: "PATCH",
    path: "/api/v1/files/{fileId}",
    summary: "Rename a file",
    description: `${EDIT} Adds no version, so currentName protects against a change in between. A new version that is uploaded without a name keeps the new one, one with a name renames the file again.`,
    params: fileParamsSchema,
    body: fileChangeSchema,
    responses: { 200: fileSchema.extend({ before: beforeName }) },
    errors: [409],
    batch: async () =>
      (await import("@/app/api/v1/files/[fileId]/route")).PATCH,
  },
  {
    method: "POST",
    path: MOVE,
    summary: "Move files and folders",
    description: `Into a folder or to the top of a place, their own or another one. ${MOVE_RULES} A file keeps its id and takes all versions along, and what points to it keeps doing so. Counts one change for each named file and folder. ${CHANGES}`,
    body: fileMoveSchema,
    responses: { 200: fileMovedSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: `${MOVE}/preview`,
    summary: "What moving files and folders would do",
    description: `Who gets access, whether somebody loses it, how much goes along and where the files are used. Changes nothing and is refused like the move. ${MOVE_RULES}`,
    body: fileMoveSchema,
    storesNothing: true,
    responses: { 200: fileMovePreviewSchema },
    errors: [409],
  },
  {
    method: "POST",
    path: "/api/v1/files/copy",
    summary: "Copy files and folders",
    description: `Into a folder or to the top of a place, their own or another one, all or nothing. For everybody who may see them and edit in the target, which lies in the same workspace and is not archived. A copy is a new file with the current released version, a folder is copied with what is in it. Earlier versions, attachments and whatever points to a file stay with the original. Of a folder and something in it the folder counts. 409 for a folder that would lie deeper than ${FOLDER_MAX_DEPTH} folders, for more than ${COPY_MAX_FILES} files or folders or ${COPY_MAX_BYTES} bytes together, and when none of the files has been released. 503 when the storage fails, and then nothing was created. Counts one change for each named file and folder. ${CHANGES}`,
    body: fileCopySchema,
    responses: { 201: filesCopiedSchema },
    errors: [409, 503, 507],
  },
];
