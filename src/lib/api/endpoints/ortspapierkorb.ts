import { z } from "zod";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { shownOnSchema } from "./base-trash";
import { baseParamsSchema } from "./bases";
import { nextCursor, teamspaceParamsSchema } from "./projektwissen";
import { projectParamsSchema, workspaceParamsSchema } from "./zugriff";

const placeVersion = z.int().meta({
  description:
    "Needed to restore it. The one it had before, its deletion does not change it.",
});
const trashedPlaceShape = {
  id: z.uuid(),
  kind: z.enum(["project", "teamspace", "base"]),
  name: z.string(),
  deletedAt: z.string().meta({ description: "ISO 8601 in UTC." }),
  deletedBy: actorSchema.meta({ description: "Always a person." }),
  restorableUntil: z.string().nullable().meta({
    description:
      "ISO 8601 in UTC. After that it cannot be restored any more. null when the workspace keeps its trash without an end.",
  }),
  version: placeVersion,
};
export const trashedPlaceSchema = z.object(trashedPlaceShape);
export const PLACE_TRASH_FIELDS = Object.keys(trashedPlaceShape);
export const placeTrashListQuerySchema = listQuery(
  PLACE_TRASH_FIELDS,
  PLACE_TRASH_FIELDS,
);
export const placeTrashCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});
export const placeRestorationSchema = z.strictObject({
  version: versionField,
});
const restoredPlaceSchema = z.object({
  id: z.uuid(),
  kind: trashedPlaceShape.kind,
  name: z.string(),
  version: z.int().meta({ description: "Needed to change it." }),
});
const deletionPreviewSchema = z.object({
  tasks: z.int().meta({ description: "0 but for a project." }),
  tasksElsewhere: z.int().meta({
    description:
      "Of those the ones that stay in another project the account sees. One in a personal area does not keep a task of the team.",
  }),
  pages: z.int().meta({ description: "0 for a base." }),
  files: z.int().meta({ description: "0 for a base." }),
  boards: z.int().meta({ description: "0 for a base." }),
  tables: z.int().meta({ description: "0 but for a base." }),
  entries: z.int().meta({ description: "Of all tables, 0 but for a base." }),
  shownOn: shownOnSchema.nullable().meta({
    description: "Of a base where pages show it, otherwise null.",
  }),
  restorableUntil: trashedPlaceShape.restorableUntil.meta({
    description:
      "Until when it could be restored, ISO 8601 in UTC. null when the workspace keeps its trash without an end.",
  }),
});

const BY_A_PERSON =
  "and a session, a token answers 403 token_not_allowed, whatever it may do otherwise.";

const placeTrash = (
  kind: "project" | "teamspace" | "base",
  path: string,
  params: Endpoint["params"],
): Endpoint[] => [
  {
    method: "DELETE",
    path,
    summary: `Move a ${kind} to the trash`,
    description: `Needs the permission to manage it ${BY_A_PERSON} It is gone for everybody at once, with everything in it: for owners, agents and webhooks too.${kind === "project" ? " Tasks that are in another project as well stay there, but one in a personal area does not keep a task of the team." : ""} Needs the version in If-Match. Until restorableUntil it can be restored, meanwhile only the trash of the workspace shows it.`,
    params,
    responses: { 200: trashedPlaceSchema },
    versioned: true,
    right: "delete",
  },
  {
    method: "GET",
    path: `${path}/deletion-preview`,
    summary: `What deleting a ${kind} would take along`,
    description: `Needs the permission to manage it ${BY_A_PERSON} Changes nothing. What is in the trash already is not counted.`,
    params,
    responses: { 200: deletionPreviewSchema },
  },
  {
    method: "POST",
    path: `${path}/restore`,
    summary: `Restore a ${kind} from the trash`,
    description: `Brings it back with everything as it was, members included. What had been deleted in it before stays in the trash, and whoever left the workspace meanwhile does not come back. Needs the permission to manage it that the account would have without the trash ${BY_A_PERSON} 404 for one that is not in the trash or that the account may not restore.`,
    params,
    body: placeRestorationSchema,
    responses: { 200: restoredPlaceSchema },
    versioned: true,
  },
];

export const ortspapierkorbEndpoints: Endpoint[] = [
  ...placeTrash("project", "/api/v1/projects/{projectId}", projectParamsSchema),
  ...placeTrash(
    "teamspace",
    "/api/v1/teamspaces/{teamspaceId}",
    teamspaceParamsSchema,
  ),
  ...placeTrash("base", "/api/v1/bases/{baseId}", baseParamsSchema),
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/trash/places",
    summary: "The deleted projects, teamspaces and bases of a workspace",
    description: `Those the account may restore. Needs a session, a token answers 403 token_not_allowed. The last deleted one comes first. The workspace sets how long one stays, 30 days unless changed.`,
    params: workspaceParamsSchema,
    query: placeTrashListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(trashedPlaceSchema.partial()),
        nextCursor,
      }),
    },
  },
];
