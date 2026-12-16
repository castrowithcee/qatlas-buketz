import { z } from "zod";
import type { Endpoint } from "../contract";
import { cursorParam, fieldsParam, limitParam } from "../query";

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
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
    description: "The account the token or session belongs to.",
    responses: { 200: accountSchema },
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
