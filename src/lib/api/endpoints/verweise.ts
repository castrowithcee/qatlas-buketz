import { z } from "zod";
import type { Endpoint } from "../contract";
import type { ApiRoute } from "../route";
import { DEFAULT_LIMIT, fieldsParam, listQuery } from "../query";
import { linkedId, taskId } from "../task-ids";
import { PROJECT_FIELDS, projectParamsSchema, projectSchema } from "./zugriff";

const linkShape = {
  direction: z.enum(["incoming", "outgoing"]).meta({
    description:
      "outgoing: this object names the other one, or the link was made by hand at it.",
  }),
  origin: z.enum(["manual", "text", "description"]).meta({
    description:
      "manual: made by hand. text: a reference or bookmark in the text of a page, a board that it shows or whose address stands there, or an address of this instance as the link of an element on a board. description: an address of this instance in the description of a task or of an entry of a base.",
  }),
  kind: z
    .enum(["page", "task", "project", "board", "teamspace", "base_entry"])
    .meta({
      description:
        "Only the links of boards lead to teamspaces. base_entry is an entry of a base whose description names the object. Those that link to it in a field are at its base-entries.",
    }),
  id: z.uuid(),
  title: z.string().meta({
    description:
      "For a project, a board, a teamspace or an entry its name, empty for an entry without one.",
  }),
  shortId: z.string().nullable().meta({
    description: "Of a task its short id, such as WEB-12. null for others.",
  }),
};
export const linkSchema = z.object(linkShape);
const LINK_FIELDS = Object.keys(linkShape);
export const LINK_CORE_FIELDS = LINK_FIELDS;
export const linkListQuerySchema = listQuery(LINK_FIELDS, LINK_CORE_FIELDS);
export const linkCursorSchema = z.object({
  direction: linkShape.direction,
  origin: linkShape.origin,
  kind: linkShape.kind,
  id: linkShape.id,
});

const hidden = z.int().meta({
  description:
    "Entries whose other end the account does not see. Nothing else is told about them.",
});
const nextCursor = z.string().nullable().meta({
  description: "Cursor of the next page, null on the last page.",
});
/** The field links of a task, a page or a project. */
export const linksFieldSchema = z
  .object({
    items: z.array(linkSchema),
    hidden,
    nextCursor,
  })
  .meta({
    description: `Only with fields=links: the first ${DEFAULT_LIMIT} entries. The rest comes from the links endpoint of the object with this cursor.`,
  });

export const projectQuerySchema = z.strictObject({
  fields: fieldsParam(
    [...PROJECT_FIELDS, "workspaceId", "links"],
    PROJECT_FIELDS,
  ),
});

export const taskLinkParamsSchema = z.object({
  taskId: taskId(),
  kind: z.enum(["page", "board"]),
  linkedId: z.uuid(),
});
export const pageLinkParamsSchema = z.object({
  pageId: z.uuid(),
  kind: z.enum(["page", "task", "board"]),
  linkedId: linkedId(),
});
export const boardLinkParamsSchema = z.object({
  boardId: z.uuid(),
  kind: z.enum(["page", "task", "board"]),
  linkedId: linkedId(),
});

export function linkList(
  what: "task" | "page" | "project" | "board" | "teamspace" | "entry",
  path: string,
  params: z.ZodObject,
): Endpoint {
  return {
    method: "GET",
    path,
    summary: `What ${what === "entry" ? "the description of an entry links to" : `a ${what} is linked with`}`,
    description: `For everybody who sees the ${what}, both directions, paged with limit and cursor. A link gives no access: of an end the account does not see only the number is told, in hidden. Deleted ends are left out until they are restored, only pages and boards in personal areas the account does not see count on.`,
    params,
    query: linkListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(linkSchema.partial()),
        nextCursor,
        hidden,
      }),
    },
  };
}

const named = z.object({ id: z.uuid(), name: z.string() });
const linkingEntryShape = {
  id: z.uuid(),
  name: z.string().nullable().meta({
    description: "The name of the entry, null when it is empty.",
  }),
  table: named,
  base: named,
  field: named.meta({
    description:
      "The field with the link. An entry that links in several fields is listed for each.",
  }),
};
const LINKING_ENTRY_FIELDS = Object.keys(linkingEntryShape);
export const LINKING_ENTRY_CORE_FIELDS = LINKING_ENTRY_FIELDS;
export const linkingEntryListQuerySchema = listQuery(
  LINKING_ENTRY_FIELDS,
  LINKING_ENTRY_CORE_FIELDS,
);
export const linkingEntryCursorSchema = z.object({
  fieldId: z.uuid(),
  entryId: z.uuid(),
});

function entryList(
  what: "task" | "page" | "project",
  path: string,
  params: z.ZodObject,
): Endpoint {
  return {
    method: "GET",
    path,
    summary: `The entries of bases that link to a ${what}`,
    description: `For everybody who sees the ${what}, paged with limit and cursor. The links are made in the entries, and the ${what} keeps its version. Of entries in a base that the account does not see only the number is told, in hidden.`,
    params,
    query: linkingEntryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(z.object(linkingEntryShape).partial()),
        nextCursor,
        hidden: z.int().meta({
          description:
            "Links from entries of bases that the account does not see. Nothing else is told about them.",
        }),
      }),
    },
  };
}

const RIGHTS =
  "Needs the permission to edit at one of the two ends and sight of both. Both keep their version, the changes of the workspace name them both.";

/** Making and removing a link by hand at one of its ends. */
function manual(
  path: string,
  params: z.ZodObject,
  linked: string,
  route: () => Promise<{ PUT: ApiRoute; DELETE: ApiRoute }>,
): Endpoint[] {
  return [
    {
      method: "PUT",
      path,
      summary: `Link with ${linked} by hand`,
      description: `${RIGHTS} A link that is there already, made at either end, stays as it is.`,
      params,
      responses: { 200: linkSchema },
      batch: async () => (await route()).PUT,
    },
    {
      method: "DELETE",
      path,
      summary: `Remove the link by hand with ${linked}`,
      description: `${RIGHTS} What a text or a description names stays.`,
      params,
      responses: { 204: null },
      batch: async () => (await route()).DELETE,
    },
  ];
}

export const verweiseEndpoints: Endpoint[] = [
  linkList(
    "task",
    "/api/v1/tasks/{taskId}/links",
    z.object({ taskId: taskId() }),
  ),
  linkList(
    "page",
    "/api/v1/pages/{pageId}/links",
    z.object({ pageId: z.uuid() }),
  ),
  linkList(
    "project",
    "/api/v1/projects/{projectId}/links",
    projectParamsSchema,
  ),
  linkList(
    "board",
    "/api/v1/boards/{boardId}/links",
    z.object({ boardId: z.uuid() }),
  ),
  linkList(
    "teamspace",
    "/api/v1/teamspaces/{teamspaceId}/links",
    z.object({ teamspaceId: z.uuid() }),
  ),
  entryList(
    "task",
    "/api/v1/tasks/{taskId}/base-entries",
    z.object({ taskId: taskId() }),
  ),
  entryList(
    "page",
    "/api/v1/pages/{pageId}/base-entries",
    z.object({ pageId: z.uuid() }),
  ),
  entryList(
    "project",
    "/api/v1/projects/{projectId}/base-entries",
    projectParamsSchema,
  ),
  ...manual(
    "/api/v1/tasks/{taskId}/links/{kind}/{linkedId}",
    taskLinkParamsSchema,
    "a page or a board",
    () => import("@/app/api/v1/tasks/[taskId]/links/[kind]/[linkedId]/route"),
  ),
  ...manual(
    "/api/v1/pages/{pageId}/links/{kind}/{linkedId}",
    pageLinkParamsSchema,
    "a page, a task or a board",
    () => import("@/app/api/v1/pages/[pageId]/links/[kind]/[linkedId]/route"),
  ),
  ...manual(
    "/api/v1/boards/{boardId}/links/{kind}/{linkedId}",
    boardLinkParamsSchema,
    "a page, a task or a board",
    () => import("@/app/api/v1/boards/[boardId]/links/[kind]/[linkedId]/route"),
  ),
  {
    method: "GET",
    path: "/api/v1/projects/{projectId}",
    summary: "One project",
    description:
      "For everybody who sees it. Without fields all of them but links.",
    params: projectParamsSchema,
    query: projectQuerySchema,
    responses: {
      200: projectSchema
        .extend({
          workspaceId: z.uuid().meta({ description: "Only with fields." }),
          links: linksFieldSchema,
        })
        .partial(),
    },
  },
];
