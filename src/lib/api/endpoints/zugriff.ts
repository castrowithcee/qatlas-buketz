import { z } from "zod";
import type { Endpoint } from "../contract";
import { cursorParam, fieldsParam, limitParam } from "../query";

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
});

const reachableName = z.string().nullable().meta({
  description: "Null when the account no longer reaches it.",
});

export const meSchema = accountSchema.extend({
  token: z
    .object({
      id: z.uuid(),
      name: z.string(),
      readOnly: z.boolean(),
      scope: z
        .object({
          workspaces: z
            .array(z.object({ id: z.uuid(), name: reachableName }))
            .meta({ description: "Reachable with all their projects." }),
          projects: z
            .array(
              z.object({
                id: z.uuid(),
                name: reachableName,
                workspaceId: z.uuid().nullable(),
                workspaceName: reachableName,
              }),
            )
            .meta({
              description:
                "Single projects; their workspace is reachable only with these.",
            }),
        })
        .nullable()
        .meta({
          description:
            "Workspaces and projects the token is restricted to, null without such a restriction.",
        }),
    })
    .nullable()
    .meta({ description: "The calling token, null for a session." }),
});

export const WORKSPACE_FIELDS = ["id", "name", "canManageMembers"] as const;
export const WORKSPACE_CORE_FIELDS = ["id", "name"] as const;

export const workspaceSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    canManageMembers: z
      .boolean()
      .meta({ description: "Whether the account may manage the members." }),
  })
  .partial();

export const workspaceCursorSchema = z.object({
  name: z.string(),
  id: z.uuid(),
});

export const workspaceListQuerySchema = z.strictObject({
  limit: limitParam,
  cursor: cursorParam,
  fields: fieldsParam(WORKSPACE_FIELDS, WORKSPACE_CORE_FIELDS),
});

export const workspaceListSchema = z.object({
  data: z.array(workspaceSchema),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});

export const zugriffEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: "/api/v1/me",
    summary: "The calling account",
    description:
      "The account the token or session belongs to, and the restriction of the calling token.",
    responses: { 200: meSchema },
  },
  {
    method: "GET",
    path: "/api/v1/workspaces",
    summary: "The workspaces of the calling account",
    description:
      "Only workspaces the account is a member of, also for an instance admin. Sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    query: workspaceListQuerySchema,
    responses: { 200: workspaceListSchema },
  },
];
