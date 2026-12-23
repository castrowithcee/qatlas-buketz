import { z } from "zod";
import type { Endpoint } from "../contract";
import type { ApiRoute } from "../route";
import { DEFAULT_LIMIT, fieldsParam, listQuery } from "../query";
import { PROJECT_FIELDS, projectParamsSchema, projectSchema } from "./zugriff";

const linkShape = {
  direction: z.enum(["incoming", "outgoing"]).meta({
    description:
      "outgoing: this object names the other one, or the link was made by hand at it.",
  }),
  origin: z.enum(["manual", "text", "description"]).meta({
    description:
      "manual: made by hand. text: a reference or bookmark in the text of a page. description: an address of this instance in the description of a task.",
  }),
  kind: z.enum(["page", "task", "project"]),
  id: z.uuid(),
  title: z.string(),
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
  fields: fieldsParam([...PROJECT_FIELDS, "links"], PROJECT_FIELDS),
});

export const taskLinkParamsSchema = z.object({
  taskId: z.uuid(),
  kind: z.enum(["page"]),
  linkedId: z.uuid(),
});
export const pageLinkParamsSchema = z.object({
  pageId: z.uuid(),
  kind: z.enum(["page", "task"]),
  linkedId: z.uuid(),
});

function list(
  what: "task" | "page" | "project",
  path: string,
  params: z.ZodObject,
): Endpoint {
  return {
    method: "GET",
    path,
    summary: `What a ${what} is linked with`,
    description: `For everybody who sees the ${what}, both directions, paged with limit and cursor. A link gives no access: of an end the account does not see only the number is told, in hidden. Deleted ends are left out until they are restored.`,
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
  list("task", "/api/v1/tasks/{taskId}/links", z.object({ taskId: z.uuid() })),
  list("page", "/api/v1/pages/{pageId}/links", z.object({ pageId: z.uuid() })),
  list("project", "/api/v1/projects/{projectId}/links", projectParamsSchema),
  ...manual(
    "/api/v1/tasks/{taskId}/links/{kind}/{linkedId}",
    taskLinkParamsSchema,
    "a page",
    () => import("@/app/api/v1/tasks/[taskId]/links/[kind]/[linkedId]/route"),
  ),
  ...manual(
    "/api/v1/pages/{pageId}/links/{kind}/{linkedId}",
    pageLinkParamsSchema,
    "a page or a task",
    () => import("@/app/api/v1/pages/[pageId]/links/[kind]/[linkedId]/route"),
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
      200: projectSchema.extend({ links: linksFieldSchema }).partial(),
    },
  },
];
