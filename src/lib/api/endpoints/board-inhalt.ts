import { z } from "zod";
import { drawSchema } from "@/lib/boards/format/draw-input";
import {
  MAX_ELEMENT_BYTES,
  MAX_ELEMENTS,
  MAX_ELEMENTS_PER_WRITE,
  MAX_FILE_BYTES,
  MAX_ID_LENGTH,
} from "@/lib/boards/format/limits";
import { BOARD_NAME_MAX_LENGTH, BOARD_SAVE_REASONS } from "@/lib/boards/rules";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema, entryOrder, versionNumber } from "./aufgaben";
import { boardParamsSchema, boardSchema } from "./boards";
import { hiddenVersionsSchema, nextCursor } from "./projektwissen";

/** What is on a board: its elements, the whole as a file or image, and its versions. */

const revisionField = z.int().min(0).max(999_999_999).optional();
const overviewShape = {
  id: z.string(),
  type: z.string().meta({
    description:
      "rectangle, ellipse, diamond, text, arrow, line, freedraw, frame, image or another one that an editor knows.",
  }),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  text: z.string().nullable().meta({
    description:
      "Of a text, the label of a shape or arrow, or the title of a frame. Untrusted content. A label is not listed on its own.",
  }),
  from: z.string().nullable().meta({
    description: "ID of the element the start of an arrow or line is bound to.",
  }),
  to: z.string().nullable().meta({
    description: "ID of the element its end is bound to.",
  }),
  frame: z.string().nullable().meta({ description: "ID of its frame." }),
  link: z.string().nullable(),
  file: z.string().nullable().meta({
    description: "ID of the file an image shows.",
  }),
};
export const ELEMENT_FIELDS = Object.keys(overviewShape);
export const ELEMENT_CORE_FIELDS = [
  "id",
  "type",
  "x",
  "y",
  "width",
  "height",
  "text",
  "from",
  "to",
] as const;
export const elementListQuerySchema = listQuery(
  ELEMENT_FIELDS,
  ELEMENT_CORE_FIELDS,
).extend({
  type: z.string().max(500).optional().meta({
    description: "Comma separated list of types, only elements of these.",
  }),
});
/** The last element of a part, and its layer in case it is gone. */
export const elementCursorSchema = z.object({
  id: z.string(),
  index: z.string(),
});
export const elementParamsSchema = boardParamsSchema.extend({
  elementId: z.string().min(1).max(MAX_ID_LENGTH),
});
const wholeElementSchema = z.looseObject({ id: z.string(), type: z.string() });

export const drawingSchema = drawSchema.extend({
  revision: revisionField.meta({
    description:
      "Optional, also as If-Match: the revision the change is based on.",
  }),
});
const ids = (description: string) =>
  z.array(z.string()).meta({ description: `IDs. ${description}` });
const writtenShape = {
  revision: z.int().meta({ description: "The current revision." }),
  added: ids("New elements, labels included."),
  changed: ids("Elements with other fields, those that followed included."),
  removed: ids("Elements that are gone, labels included."),
};
export const drawnSchema = z.object({
  ...writtenShape,
  refs: z.record(z.string(), z.string()).meta({
    description: "The ID of each new element that was sent with a ref.",
  }),
});
export const boardFileSchema = z
  .looseObject({
    type: z.literal("excalidraw"),
    version: z.literal(2),
    elements: z.array(wholeElementSchema),
    appState: z
      .looseObject({
        viewBackgroundColor: z.string(),
        gridSize: z.number().nullable(),
        gridModeEnabled: z.boolean(),
      })
      .partial(),
    files: z.looseObject({}),
  })
  .meta({ description: "An .excalidraw file, format version 2." });
export const replacedSchema = z.object({
  ...writtenShape,
  version: boardSchema.shape.version,
  name: z.string(),
});

const boardActorSchema = actorSchema
  .extend({
    type: z.enum(["agent", "account", "guest"]),
    guestName: z.string().optional().meta({
      description:
        "Only of a guest: the name they gave themselves. It proves nothing.",
    }),
  })
  .meta({
    description:
      "Who acted. With type agent it was an agent with a token of the account, not the person. Show tokenName first then. A guest had the link to the board and no account. Never show guestName without saying that.",
  });

const versionShape = {
  number: z.int().meta({
    description:
      "Rises with every version of the board. Not the version needed to change the board.",
  }),
  boardName: z.string(),
  reason: z.enum(BOARD_SAVE_REASONS).meta({
    description:
      "Why it was made. automatic: the board rested for five minutes, or its first unsaved change was 30 minutes ago. requested: somebody asked for it. before_agent: what others had changed when an agent was about to write. agent: what the agent has written. before_guest: the board when somebody without an account was about to draw for the first time. before_restore and before_replace: what a restored version or a file was about to replace.",
  }),
  name: z.string().nullable().meta({
    description: "The name of a requested version, null for all others.",
  }),
  revision: z
    .int()
    .meta({ description: "The revision of the content it holds." }),
  actors: z.array(boardActorSchema).meta({
    description:
      "Everybody who changed something since the version before. Empty when nothing had changed.",
  }),
  createdAt: z.string().meta({ description: "ISO 8601 in UTC." }),
};
export const boardVersionSchema = z.object(versionShape);
export const BOARD_VERSION_CORE_FIELDS = [
  "number",
  "reason",
  "name",
  "actors",
  "createdAt",
] as const;
export const boardVersionListQuerySchema = listQuery(
  Object.keys(versionShape),
  BOARD_VERSION_CORE_FIELDS,
).extend({ order: entryOrder });
export const boardVersionParamsSchema = boardParamsSchema.extend({
  number: versionNumber,
});
export const boardVersionCreationSchema = z.strictObject({
  name: z.string().meta({
    description: `1 to ${BOARD_NAME_MAX_LENGTH} characters after trimming, in one line.`,
  }),
});
export const boardVersionCompareQuerySchema = z.strictObject({
  from: versionNumber.meta({ description: "Number of the old side." }),
  to: versionNumber.meta({ description: "Number of the new side." }),
});
const comparedElement = z.object({ id: z.string(), type: z.string() });
const boardComparisonSchema = z.object({
  board: z
    .array(z.enum(["name", "background", "gridSize", "gridEnabled"]))
    .meta({ description: "What differs of the board itself." }),
  added: z.array(comparedElement),
  removed: z.array(comparedElement),
  changed: z.array(
    comparedElement.extend({
      fields: z.array(z.string()).meta({
        description:
          "Names of the fields that differ, as in the .excalidraw file.",
      }),
    }),
  ),
});
export const boardVersionRestorationSchema = z.strictObject({
  revision: revisionField.meta({
    description:
      "Optional, also as If-Match: the revision that was looked at before.",
  }),
});

const CONTENT = "/api/v1/boards/{boardId}/content";
const ELEMENTS = "/api/v1/boards/{boardId}/elements";
const VERSIONS = "/api/v1/boards/{boardId}/versions";
const VERSION = `${VERSIONS}/{number}`;
const EDIT =
  "Needs the permission to edit in the place, 409 in an archived one.";
const READERS =
  "For everybody who may see the place. The ETag header holds the revision.";
const CONFLICT =
  "409 element_conflict changes nothing: since that revision others changed a field that this would change too, and error.elements names element and field. A revision counts for 24 hours after it was replaced, then 409 revision_expired.";
const VERSION_RIGHTS =
  "Needs the permission to see the history in the place of the board.";
const SVG =
  "Drawn with clean lines instead of hand-drawn ones. Texts and links come from others: show it as an image or under its Content-Security-Policy, never inside of a page.";
const OVERVIEW =
  "One entry per element, from back to front, with what it says and what it is connected to. Positions are rounded, and a label appears as the text of its shape or arrow. Paged with limit and cursor.";
const FILE =
  "As an .excalidraw file, which other tools open as well. An image names its file in the storage as customData.file, its bytes are not in here.";

export const boardInhaltEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: ELEMENTS,
    summary: "The elements of a board as an overview",
    description: `${OVERVIEW} ${READERS}`,
    params: boardParamsSchema,
    query: elementListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(overviewShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: `${ELEMENTS}/{elementId}`,
    summary: "One element of a board",
    description: `With all of its fields, named as in the .excalidraw file. ${READERS}`,
    params: elementParamsSchema,
    responses: { 200: wholeElementSchema },
  },
  {
    method: "POST",
    path: ELEMENTS,
    summary: "Add, change and remove elements of a board",
    description: `All of it or nothing, up to ${MAX_ELEMENTS_PER_WRITE} elements, otherwise 413. For a flow chart add shapes with text and arrows with from and to, a ref names a new shape for them; the arrows then find their way themselves. Without a revision the change is joined field by field with what others do at the same time. ${CONFLICT} 422 unknown_element for one that the board does not have, 422 unknown_file for a file that does not lie in the place of the board or is hidden from the account. 413 board_too_large beyond ${MAX_ELEMENTS} elements, and an element holds at most ${MAX_ELEMENT_BYTES} bytes. ${EDIT} Appears in open boards at once. With a token the result is also saved among the versions of the board. The answer holds IDs, never content.`,
    params: boardParamsSchema,
    body: drawingSchema,
    responses: { 200: drawnSchema },
    versioned: "revision",
    errors: [413],
  },
  {
    method: "GET",
    path: CONTENT,
    summary: "The whole content of a board",
    description: `${FILE} ${READERS} The revision passes as If-Match of a PUT.`,
    params: boardParamsSchema,
    responses: { 200: boardFileSchema },
  },
  {
    method: "PUT",
    path: CONTENT,
    summary: "Replace the content of a board",
    description: `Read it, change the file and send the whole back, up to ${MAX_FILE_BYTES} bytes, with the revision from the ETag in If-Match, which is required. Elements are the same if they have the same id. Only what differs from that revision is written, so what others changed elsewhere since stays. ${CONFLICT} An element that is missing goes. Background and grid follow the file. A file that cannot be read as a board answers 422 invalid_content. The images that it brings along in files become files of the place, one for the same content, and the elements name them as customData.file from then on. Like every upload they wait for the virus scan, until then only who sent them sees them. Only PNG, JPEG, GIF and WebP, told by the content, otherwise 422 unsupported_image, and none larger than a file may be, otherwise 413. A call that is refused leaves none of them. 422 unknown_file for a file that does not lie there or is hidden from the account. 413 board_too_large beyond ${MAX_ELEMENTS} elements. ${EDIT} What it replaces is saved as a version first, unless it is one already. The answer holds IDs, never content.`,
    params: boardParamsSchema,
    body: boardFileSchema,
    largeBody: true,
    responses: { 200: replacedSchema },
    versioned: "revision",
    errors: [413, 503, 507],
  },
  {
    method: "GET",
    path: "/api/v1/boards/{boardId}/svg",
    summary: "A board as an image",
    description: `${SVG} ${READERS}`,
    params: boardParamsSchema,
    responses: { 200: "svg" },
  },
  {
    method: "GET",
    path: VERSIONS,
    summary: "The saved versions of a board",
    description: `What the board was, with who changed it. A version is saved when the board rests, at the latest 30 minutes after its first unsaved change, on request, before and after an agent changes it, and before a version or a file replaces it. ${VERSION_RIGHTS} Versions that stay with the history of another place are left out, and then hiddenVersions is true.`,
    params: boardParamsSchema,
    query: boardVersionListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(boardVersionSchema.partial()),
        nextCursor,
        hiddenVersions: hiddenVersionsSchema,
      }),
    },
  },
  {
    method: "POST",
    path: VERSIONS,
    summary: "Save a version of a board",
    description: `Saves the current content with name, background and grid under a name, also when nothing changed since the last version. ${VERSION_RIGHTS} ${EDIT} Changes neither version nor revision of the board.`,
    params: boardParamsSchema,
    body: boardVersionCreationSchema,
    responses: { 201: boardVersionSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${VERSIONS}/compare`,
    summary: "What differs between two versions of a board",
    description: `Elements are the same if they have the same id. Names fields, never content. ${VERSION_RIGHTS}`,
    params: boardParamsSchema,
    query: boardVersionCompareQuerySchema,
    responses: { 200: boardComparisonSchema },
  },
  {
    method: "GET",
    path: `${VERSION}/elements`,
    summary: "The elements of a version of a board as an overview",
    description: `${OVERVIEW} ${VERSION_RIGHTS}`,
    params: boardVersionParamsSchema,
    query: elementListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(overviewShape).partial()),
        nextCursor,
      }),
    },
  },
  {
    method: "GET",
    path: `${VERSION}/content`,
    summary: "The whole content of a version of a board",
    description: `${FILE} ${VERSION_RIGHTS}`,
    params: boardVersionParamsSchema,
    responses: { 200: boardFileSchema },
  },
  {
    method: "GET",
    path: `${VERSION}/svg`,
    summary: "A version of a board as an image",
    description: `${SVG} ${VERSION_RIGHTS}`,
    params: boardVersionParamsSchema,
    responses: { 200: "svg" },
  },
  {
    method: "POST",
    path: `${VERSION}/restore`,
    summary: "Restore a version of a board",
    description: `Brings back elements, name, background and grid as a new change that holds only what differs, and no version goes away. What it replaces is saved as a version first, unless it is one already. With a revision: ${CONFLICT} Images come back as they were, also with a file that is gone or hidden from the account. ${VERSION_RIGHTS} ${EDIT} The answer holds IDs, never content.`,
    params: boardVersionParamsSchema,
    body: boardVersionRestorationSchema,
    responses: { 200: replacedSchema },
    versioned: "revision",
    errors: [413],
  },
];
