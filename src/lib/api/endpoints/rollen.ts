import { z } from "zod";
import { PERMISSIONS } from "@/lib/permissions/catalog";
import type { Endpoint } from "../contract";
import { listQuery } from "../query";
import { workspaceParamsSchema } from "./zugriff";

export const roleSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  level: z.enum(["workspace", "place"]).meta({
    description:
      "workspace: held by members of the workspace. place: held by accounts and groups in a project, teamspace or base.",
  }),
  permissions: z.array(z.enum(PERMISSIONS)).meta({
    description:
      "What the role allows. Those that start with project. count in every kind of place.",
  }),
  predefined: z.boolean().meta({
    description:
      "Whether it is the same in every workspace and cannot be changed.",
  }),
  usage: z
    .object({
      members: z.int().meta({
        description:
          "Memberships with this role: in the workspace, or in its places.",
      }),
      groups: z.int().meta({
        description: "Groups with this role in a place, once per place.",
      }),
      invitations: z.int().meta({ description: "Open invitations." }),
    })
    .nullable()
    .meta({
      description:
        "How often it is used, without personal areas. null without the permission to manage the roles of the workspace.",
    }),
  version: z.int().meta({
    description: "Of the name and the permissions. Who has it does not count.",
  }),
});
const ROLE_FIELDS = Object.keys(roleSchema.shape);
export const ROLE_CORE_FIELDS = ["id", "name"] as const;
export const roleListQuerySchema = listQuery(ROLE_FIELDS, ROLE_CORE_FIELDS);
export const roleParamsSchema = workspaceParamsSchema.extend({
  roleId: z.uuid(),
});

const ROLES = "/api/v1/workspaces/{workspaceId}/roles";

export const rollenEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: ROLES,
    summary: "The roles of a workspace",
    description:
      "The predefined ones and those of the workspace that the account may see: whoever can give them, and everybody who has one or sees somebody with it in a place. Sorted by name, paged with limit and cursor. Without fields only id and name are returned. Roles are changed in the app alone.",
    params: workspaceParamsSchema,
    query: roleListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(roleSchema.partial()),
        nextCursor: z.string().nullable().meta({
          description: "Cursor of the next page, null on the last page.",
        }),
      }),
    },
  },
  {
    method: "GET",
    path: `${ROLES}/{roleId}`,
    summary: "One role",
    description: "For everybody who may see it.",
    params: roleParamsSchema,
    responses: { 200: roleSchema },
  },
];
