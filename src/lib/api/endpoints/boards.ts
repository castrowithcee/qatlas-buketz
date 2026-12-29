import { z } from "zod";
import { MAX_GRID_SIZE } from "@/lib/boards/format/look";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import { versionField, type Endpoint } from "../contract";
import { fieldsParam, listQuery } from "../query";
import { personalParamsSchema } from "./persoenlich";
import { COPY_MAX_BYTES, COPY_MAX_FILES } from "@/lib/pages/rules";
import {
  copyLeftField,
  countTargets,
  LEAVES_AREA,
  movedPageSchema,
  nextCursor,
  ONE_TARGET,
  oneTarget,
  pagePlacePreviewSchema,
  shownSymbolSchema,
  targetShape,
  teamspaceParamsSchema,
  trashedPageShape,
} from "./projektwissen";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

const historyOnly =
  "null unless the account may see the history in the place, because only then it may see who worked when. Also null for what stays with the history of another place, see PUT /api/v1/boards/{boardId}/place.";
const boardShape = {
  id: z.uuid(),
  projectId: z.uuid().nullable().meta({
    description: "The project the board lies in, null elsewhere.",
  }),
  teamspaceId: z.uuid().nullable().meta({
    description: "The teamspace the board lies in, null elsewhere.",
  }),
  personalId: z.uuid().nullable().meta({
    description: "The personal area the board lies in, null elsewhere.",
  }),
  name: z.string(),
  background: z
    .string()
    .meta({ description: "Color, such as #ffffff or transparent." }),
  gridSize: z.int().nullable().meta({
    description: "Distance of the lines in pixels, null for the usual one.",
  }),
  gridEnabled: z.boolean().meta({
    description: "Whether the grid is shown and holds what is drawn.",
  }),
  revision: z.int().meta({
    description:
      "Of the content, raised by every change of elements. Not the version.",
  }),
  version: z.int().meta({
    description:
      "Needed to change the board itself. Raised by every change of name, background, grid or place, by its deletion and its restoration, not by a change of its content.",
  }),
  updatedOn: z.string().meta({
    description:
      "Date of the last change of the board itself in UTC, YYYY-MM-DD.",
  }),
  createdOn: z
    .string()
    .meta({ description: "Date of the creation in UTC, YYYY-MM-DD." }),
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
  createdAt: z
    .string()
    .nullable()
    .meta({ description: `ISO 8601 in UTC, ${historyOnly}` }),
  updatedBy: z
    .uuid()
    .nullable()
    .meta({
      description: `Account id of the last change of the board itself, ${historyOnly}`,
    }),
  updatedByToken: z
    .uuid()
    .nullable()
    .meta({
      description: `Id of the API token of that change, if any. ${historyOnly}`,
    }),
  updatedAt: z
    .string()
    .nullable()
    .meta({
      description: `Time of that change, ISO 8601 in UTC, ${historyOnly}`,
    }),
};
export const boardSchema = z.object(boardShape);
export const BOARD_FIELDS = Object.keys(boardShape);
const listedBoardSchema = boardSchema.extend({
  symbol: shownSymbolSchema.meta({
    description: "What stands beside the name, null without a symbol.",
  }),
});
const LISTED_BOARD_FIELDS = Object.keys(listedBoardSchema.shape);
export const BOARD_CORE_FIELDS = ["id", "name", "version"] as const;
/** In a list over several places. */
export const WORKSPACE_BOARD_CORE_FIELDS = [
  ...BOARD_CORE_FIELDS,
  "projectId",
  "teamspaceId",
  "personalId",
] as const;
export const boardListQuerySchema = listQuery(
  LISTED_BOARD_FIELDS,
  BOARD_CORE_FIELDS,
);
export const workspaceBoardListQuerySchema = listQuery(
  LISTED_BOARD_FIELDS,
  WORKSPACE_BOARD_CORE_FIELDS,
);
export const boardCursorSchema = z.object({ name: z.string(), id: z.uuid() });

const nameField = z.string().meta({
  description: `1 to ${BOARD_NAME_MAX_LENGTH} characters after trimming, in one line. Several boards may have the same name.`,
});
export const boardParamsSchema = z.object({ boardId: z.uuid() });
export const boardQuerySchema = z.strictObject({
  fields: fieldsParam(BOARD_FIELDS, BOARD_FIELDS),
});
export const boardCreationSchema = z.strictObject({ name: nameField });
export const boardChangeSchema = z
  .strictObject({
    version: versionField,
    name: nameField.optional(),
    background: z.string().max(32).optional().meta({
      description:
        "A color like #ffffff or the name of a common one, also transparent.",
    }),
    gridSize: z.int().min(1).max(MAX_GRID_SIZE).nullable().optional(),
    gridEnabled: z.boolean().optional(),
  })
  .refine(
    (input) => Object.keys(input).some((name) => name !== "version"),
    "Send at least one of name, background, gridSize and gridEnabled.",
  );
export const boardDuplicateSchema = z
  .strictObject({
    name: nameField.optional().meta({
      description: "Of the new board. Without it that of the board.",
    }),
    ...targetShape,
  })
  .refine((targets) => countTargets(targets) <= 1, ONE_TARGET);
export const boardPlaceSchema = z
  .strictObject({
    version: versionField,
    copyLeft: copyLeftField,
    ...targetShape,
  })
  .refine(oneTarget, ONE_TARGET);
export const boardPlacePreviewQuerySchema = z
  .strictObject(targetShape)
  .refine(oneTarget, ONE_TARGET);
const BOARD_FILES =
  "The files that images of the board show and that lie in the place it leaves. Empty when it stays there. A link to a file takes none along.";
const boardPlacePreviewSchema = z.object({
  newReaders: pagePlacePreviewSchema.shape.newReaders.meta({
    description:
      "Who does not see the current place and would see the board in the target.",
  }),
  losingReaders: pagePlacePreviewSchema.shape.losingReaders.meta({
    description:
      "Who sees the current place and would not see the board in the target.",
  }),
  files: pagePlacePreviewSchema.shape.files.meta({ description: BOARD_FILES }),
});
const movedBoardSchema = boardSchema.extend({
  files: movedPageSchema.shape.files.meta({ description: BOARD_FILES }),
});

const trashedBoardShape = {
  id: z.uuid(),
  name: z.string(),
  deletedAt: trashedPageShape.deletedAt,
  deletedOn: trashedPageShape.deletedOn,
  deletedBy: trashedPageShape.deletedBy,
  restorableUntil: trashedPageShape.restorableUntil.meta({
    description:
      "ISO 8601 in UTC. After that the board is deleted for good. Where deletedAt is null, only the day, at 00:00 UTC. null when the workspace keeps its trash without an end.",
  }),
  version: z.int().meta({ description: "Needed to restore the board." }),
};
export const BOARD_TRASH_FIELDS = Object.keys(trashedBoardShape);
export const boardTrashListQuerySchema = listQuery(
  BOARD_TRASH_FIELDS,
  BOARD_TRASH_FIELDS,
);
export const boardTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const boardRestorationSchema = z
  .strictObject({
    version: versionField,
    copyLeft: copyLeftField,
    ...targetShape,
  })
  .refine((targets) => countTargets(targets) <= 1, ONE_TARGET);

const BOARD = "/api/v1/boards/{boardId}";
const EDIT =
  "Needs the permission to edit in the place. 409 in an archived place, whose boards can only be read.";
const MOVE = `Needs the permission to edit in both places. ${LEAVES_AREA} A target the account does not see, or one of another workspace, answers 404 like none at all. 409 when one of them is archived. Files that nothing else uses move along with all versions and keep their ids, all others stay, and whoever sees only the target does not see those. copyLeft copies them, up to ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together, otherwise 409. 503 when somebody keeps changing the board, or when the storage fails, and then nothing has changed. If the account may not see the history in the old place, history and versions from before the move stay hidden, wherever the board goes, from everybody who may not see them in the old place. The same goes for who added the files that move along, and when.`;

const placeBoards = (
  place: "project" | "teamspace" | "personal area",
  path: string,
  params: z.ZodObject,
  post: NonNullable<Endpoint["batch"]>,
): Endpoint[] => [
  {
    method: "GET",
    path: `${path}/boards`,
    summary: `The boards of a ${place}`,
    description: `For everybody who may see the ${place}, without their content, sorted by the start of the name, paged with limit and cursor.`,
    params,
    query: boardListQuerySchema,
    responses: {
      200: z.object({ data: z.array(listedBoardSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: `${path}/boards`,
    summary: `Create a board in a ${place}`,
    description: `An empty one. ${EDIT} The changes of the workspace name it as board in its place.`,
    params,
    body: boardCreationSchema,
    responses: { 201: boardSchema },
    errors: [409],
    batch: post,
  },
  {
    method: "GET",
    path: `${path}/trash/boards`,
    summary: `The deleted boards of a ${place}`,
    description:
      "Needs the permission to edit in the place. The last deleted board comes first. The workspace sets how long a board stays, 30 days unless changed.",
    params,
    query: boardTrashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(trashedBoardShape).partial()),
        nextCursor,
      }),
    },
  },
];

export const boardsEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/boards",
    summary: "The boards of a workspace",
    description:
      "Those of all projects, teamspaces and personal areas the account may see, without their content, sorted by the start of the name, paged with limit and cursor.",
    params: workspaceParamsSchema,
    query: workspaceBoardListQuerySchema,
    responses: {
      200: z.object({ data: z.array(listedBoardSchema.partial()), nextCursor }),
    },
  },
  ...placeBoards(
    "project",
    "/api/v1/projects/{projectId}",
    projectParamsSchema,
    async () =>
      (await import("@/app/api/v1/projects/[projectId]/boards/route")).POST,
  ),
  ...placeBoards(
    "teamspace",
    "/api/v1/teamspaces/{teamspaceId}",
    teamspaceParamsSchema,
    async () =>
      (await import("@/app/api/v1/teamspaces/[teamspaceId]/boards/route")).POST,
  ),
  ...placeBoards(
    "personal area",
    "/api/v1/personal-areas/{personalId}",
    personalParamsSchema,
    async () =>
      (await import("@/app/api/v1/personal-areas/[personalId]/boards/route"))
        .POST,
  ),
  {
    method: "GET",
    path: BOARD,
    summary: "One board",
    description:
      "For everybody who may see its place, without the content. Without fields all of them.",
    params: boardParamsSchema,
    query: boardQuerySchema,
    responses: { 200: boardSchema.partial() },
  },
  {
    method: "PATCH",
    path: BOARD,
    summary: "Change name, background or grid of a board",
    description: `What is not sent stays. ${EDIT} Sending what it has already changes nothing.`,
    params: boardParamsSchema,
    body: boardChangeSchema,
    responses: { 200: boardSchema },
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/boards/[boardId]/route")).PATCH,
  },
  {
    method: "POST",
    path: `${BOARD}/duplicate`,
    summary: "Duplicate a board",
    description: `Creates a new board with the current content, background, grid and symbol. For everybody who may see the board and edit where the new one lies: in the same place, or in another project, teamspace or personal area of the workspace. The elements keep their ids. A target the account does not see answers 404 like none at all, 409 for an archived one. For another place the files that images show are copied there, those that the account sees and that the virus scan has released, up to ${COPY_MAX_FILES} files with ${COPY_MAX_BYTES} bytes together, otherwise 409. 503 when the storage fails or a file changes meanwhile, and then nothing was created. An image of the symbol passes the virus scan again.`,
    params: boardParamsSchema,
    body: boardDuplicateSchema,
    responses: { 201: boardSchema },
    errors: [409, 503, 507],
  },
  {
    method: "GET",
    path: `${BOARD}/place/preview`,
    summary: "What moving a board to another place would do",
    description: `Who gets access to it and who loses it, and what becomes of its files. Changes nothing and is refused like the move. ${MOVE}`,
    params: boardParamsSchema,
    query: boardPlacePreviewQuerySchema,
    responses: { 200: boardPlacePreviewSchema },
    errors: [409, 503],
  },
  {
    method: "PUT",
    path: `${BOARD}/place`,
    summary: "Move a board to another place",
    description: `To a project, a teamspace or a personal area of the same workspace. It keeps its id. ${MOVE} In its own place nothing changes.`,
    params: boardParamsSchema,
    body: boardPlaceSchema,
    responses: { 200: movedBoardSchema },
    errors: [503, 507],
    versioned: true,
    batch: async () =>
      (await import("@/app/api/v1/boards/[boardId]/place/route")).PUT,
  },
  {
    method: "DELETE",
    path: BOARD,
    right: "delete",
    summary: "Move a board to the trash",
    description: `${EDIT} Needs the version in If-Match. Until restorableUntil it can be restored, meanwhile only the trash of the place shows it.`,
    params: boardParamsSchema,
    responses: { 200: z.object(trashedBoardShape) },
    versioned: true,
  },
  {
    method: "POST",
    path: `${BOARD}/restore`,
    summary: "Restore a board from the trash",
    description: `Without projectId, teamspaceId and personalId it returns to its place, which must not be archived. With another place: ${MOVE} 404 for a board that is not in the trash of a place the account may edit in.`,
    params: boardParamsSchema,
    body: boardRestorationSchema,
    responses: { 200: movedBoardSchema },
    errors: [503, 507],
    versioned: true,
  },
  {
    method: "GET",
    path: `${BOARD}/restore/preview`,
    summary: "What restoring a board in a place would do",
    description: `Who gets access to it and who loses it, and what becomes of its files. Changes nothing and is refused like the restoration. ${MOVE}`,
    params: boardParamsSchema,
    query: boardPlacePreviewQuerySchema,
    responses: { 200: boardPlacePreviewSchema },
    errors: [409, 503],
  },
];
