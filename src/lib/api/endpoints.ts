import { z } from "zod";
import { cursorParam, fieldsParam, limitParam } from "./query";

/**
 * The contract of /api/v1 in one place: the zod schemas below validate requests in the route
 * handlers and are turned into the description at /api/v1/openapi.json (openapi.ts). A handler
 * that needs a parameter or field adds it here first.
 */

export const API_RATE_LIMIT = { window: 60, max: 120 } as const;

export const errorSchema = z.object({
  error: z.object({
    code: z.string().meta({ description: "Stable, machine readable." }),
    message: z.string().meta({ description: "For people." }),
    field: z
      .string()
      .optional()
      .meta({ description: "The offending parameter or field, if any." }),
    next: z.string().meta({ description: "The next permitted step." }),
  }),
});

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

export type Endpoint = {
  path: string;
  summary: string;
  description: string;
  query?: z.ZodObject;
  response: z.ZodType;
};

export const endpoints: Record<"me" | "workspaces" | "openapi", Endpoint> = {
  me: {
    path: "/api/v1/me",
    summary: "The calling account",
    description:
      "The account the token or session belongs to, and the restriction of the calling token.",
    response: meSchema,
  },
  workspaces: {
    path: "/api/v1/workspaces",
    summary: "The workspaces of the calling account",
    description:
      "Only workspaces the account is a member of, also for an instance admin. Sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    query: workspaceListQuerySchema,
    response: workspaceListSchema,
  },
  openapi: {
    path: "/api/v1/openapi.json",
    summary: "This description",
    description: "The OpenAPI document of this API.",
    response: z.looseObject({}),
  },
};
