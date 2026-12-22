import { z } from "zod";
import { PROJECT_SHARING } from "@/lib/projects/sharing";
import { versionField, type Endpoint } from "../contract";
import { customFieldsChangeSchema, customFieldsSchema } from "../custom-fields";
import { listQuery } from "../query";

export const accountSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  email: z.string(),
});

const reachableName = z.string().nullable().meta({
  description: "Null when the account no longer reaches it.",
});

const scopedPlaces = z.array(
  z.object({
    id: z.uuid(),
    name: reachableName,
    workspaceId: z.uuid().nullable(),
    workspaceName: reachableName,
  }),
);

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
            .meta({
              description: "Reachable with all their projects and teamspaces.",
            }),
          projects: scopedPlaces.meta({
            description:
              "Single projects; their workspace is reachable only with these and the teamspaces. What the account no longer reaches is listed here, even if it was a teamspace.",
          }),
          teamspaces: scopedPlaces.meta({
            description:
              "Single teamspaces; their workspace is reachable only with these and the projects.",
          }),
        })
        .nullable()
        .meta({
          description:
            "Workspaces, projects and teamspaces the token is restricted to, null without such a restriction.",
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

export const workspaceListQuerySchema = listQuery(
  WORKSPACE_FIELDS,
  WORKSPACE_CORE_FIELDS,
);

export const workspaceListSchema = z.object({
  data: z.array(workspaceSchema),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});

const sharingField = z.enum(PROJECT_SHARING);
const SHARING =
  "Who adds tasks of the project to other projects, other tasks to it, and takes them out: editors for everybody who may edit, managers only for those who manage it.";

export const PROJECT_FIELDS = [
  "id",
  "name",
  "archived",
  "version",
  "customFields",
  "sharing",
  "role",
] as const;
export const PROJECT_CORE_FIELDS = ["id", "name"] as const;

export const projectSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  archived: z.boolean(),
  version: z.int().meta({ description: "Needed to change the project." }),
  customFields: customFieldsSchema,
  sharing: sharingField.nullable().meta({
    description: `${SHARING} null unless the account may manage the project.`,
  }),
  role: z.string().nullable().meta({
    description:
      "Name of the project role the account holds, for display. Null for an owner of the workspace who is no member of the project.",
  }),
});

export const projectCursorSchema = z.object({ name: z.string(), id: z.uuid() });

export const projectListQuerySchema = listQuery(
  PROJECT_FIELDS,
  PROJECT_CORE_FIELDS,
);

export const projectListSchema = z.object({
  data: z.array(projectSchema.partial()),
  nextCursor: z.string().nullable().meta({
    description: "Cursor of the next page, null on the last page.",
  }),
});

export const workspaceParamsSchema = z.object({ workspaceId: z.uuid() });
export const projectParamsSchema = z.object({ projectId: z.uuid() });

export const projectChangeSchema = z
  .strictObject({
    version: versionField,
    name: z.string().optional().meta({
      description: "New name, 1 to 100 characters after trimming.",
    }),
    archived: z
      .literal(true)
      .optional()
      .meta({ description: "true archives the project." }),
    sharing: sharingField.optional().meta({ description: SHARING }),
    customFields: customFieldsChangeSchema,
  })
  .refine(
    ({ name, archived, sharing, customFields }) =>
      name !== undefined ||
      archived !== undefined ||
      sharing !== undefined ||
      customFields !== undefined,
    "Send 'name', 'archived', 'sharing' or 'customFields'.",
  );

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
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/projects",
    summary: "The projects of a workspace that the calling account sees",
    description:
      "Only projects the account is a member of, also for a workspace admin, and all of them for an owner of the workspace, archived ones included. Sorted by name, paged with limit and cursor. Without fields only id and name are returned.",
    params: workspaceParamsSchema,
    query: projectListQuerySchema,
    responses: { 200: projectListSchema },
  },
  {
    method: "PATCH",
    path: "/api/v1/projects/{projectId}",
    summary: "Change a project",
    description:
      "Renames, archives, sets who shares its tasks and the values of the custom fields added to the project with target project. customFields alone need the permission to edit the project, everything else, also together with customFields, the permission to manage it. Returns the changed project with its new version.",
    params: projectParamsSchema,
    body: projectChangeSchema,
    responses: { 200: projectSchema },
    versioned: true,
  },
];
