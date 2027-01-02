import { z } from "zod";
import {
  AUTOMATION_PAUSE_REASONS,
  MAX_AUTOMATIONS,
} from "@/lib/automations/rules";
import type { PlaceKind } from "@/lib/permissions";
import { FINDING_CODES } from "@/lib/workflows/check";
import { MAX_WORKFLOW_BYTES, workflowSchema } from "@/lib/workflows/schema";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { actorSchema } from "./aufgaben";
import { time } from "./automatisierung";
import { personalParamsSchema } from "./persoenlich";
import { nextCursor, teamspaceParamsSchema } from "./projektwissen";
import {
  baseParamsSchema,
  projectParamsSchema,
  workspaceParamsSchema,
} from "./zugriff";

const placeKind = z.enum(["project", "base", "teamspace", "personal"]);
const account = z.object({ id: z.uuid(), name: z.string() });
const publication = {
  number: z.int().meta({ description: "Counts from 1." }),
  publishedAt: time.nullable().meta({
    description: "ISO 8601 in UTC, null for what was there before versions.",
  }),
  publishedBy: account.nullable(),
  tokenName: z.string().nullable().meta({
    description: "The name of the agent whose token published it.",
  }),
};
const trigger = z.string().nullable().meta({
  description:
    "The type of the trigger step, of what runs or else of the draft. Null while there is none.",
});
const version = z.int().meta({ description: "Needed to change it." });

const workflowShape = {
  id: z.uuid(),
  place: z.object({ kind: placeKind, id: z.uuid() }),
  name: z.string().meta({
    description: "Empty for one that is called after what it does.",
  }),
  trigger,
  active: z.boolean(),
  pausedAt: time.nullable(),
  pauseReason: z
    .enum([...AUTOMATION_PAUSE_REASONS, "base_restricted"])
    .nullable()
    .meta({ description: "Why it is off, null while it is on." }),
  account: account.meta({
    description:
      "The account it acts for, of one that was never published who created it.",
  }),
  tokenName: z.string().nullable(),
  published: z.object(publication).nullable().meta({
    description: "What runs, null before the first publication.",
  }),
  hasDraft: z.boolean().meta({
    description: "Something is changed that is not published.",
  }),
  lastRun: z
    .object({ status: z.enum(["done", "failed"]), finishedAt: time })
    .nullable(),
  createdAt: time,
  version,
};
export const workflowStateSchema = z.object(workflowShape);

const findingSchema = z.object({
  code: z.enum(FINDING_CODES),
  stepId: z
    .string()
    .nullable()
    .meta({ description: "Null for the workflow as a whole." }),
  setting: z.string().nullable(),
  value: z.string().nullable(),
  message: z.string(),
});
const findings = z.array(findingSchema).meta({
  description:
    "What still keeps the draft, or what runs when there is none, from being published. Empty when nothing does.",
});
const document = workflowSchema.meta({
  description:
    "The steps and their connections. A project or webhook that this account does not see is null, sending the null back keeps it. Without position unless asked for.",
});
const toldShape = { ...workflowShape, findings };
export const workflowWrittenSchema = z.object(toldShape);
export const workflowDetailSchema = z.object({ ...toldShape, document });

export const positionsQuerySchema = z.strictObject({
  positions: z.enum(["true", "false"]).optional().meta({
    description:
      "true: with the position of every step, those without one arranged. Default false.",
  }),
});

export const WORKFLOW_CORE_FIELDS = [
  "id",
  "name",
  "place",
  "trigger",
  "active",
  "pauseReason",
  "hasDraft",
  "published",
  "lastRun",
  "version",
] as const;
export const workflowListQuerySchema = listQuery(
  Object.keys(workflowShape),
  WORKFLOW_CORE_FIELDS,
);
export const workflowCursorSchema = z.object({
  key: z.string().regex(/^\d{1,18}$/),
  id: z.uuid(),
});

const trashedShape = {
  id: z.uuid(),
  name: z.string(),
  trigger,
  deletedAt: time,
  deletedOn: z.string().meta({ description: "UTC, YYYY-MM-DD." }),
  deletedBy: actorSchema.nullable(),
  restorableUntil: time.nullable().meta({
    description: "ISO 8601 in UTC. null when the trash has no end.",
  }),
  version: z.int(),
};
export const WORKFLOW_TRASH_FIELDS = Object.keys(trashedShape);
export const workflowTrashListQuerySchema = listQuery(
  WORKFLOW_TRASH_FIELDS,
  WORKFLOW_TRASH_FIELDS,
);

export const WORKFLOW_VERSION_FIELDS = Object.keys(publication);
export const workflowVersionListQuerySchema = listQuery(
  WORKFLOW_VERSION_FIELDS,
  WORKFLOW_VERSION_FIELDS,
);
export const workflowVersionCursorSchema = z.object({
  number: z.int().positive(),
});

export const workflowParamsSchema = z.object({ workflowId: z.uuid() });
export const workflowVersionParamsSchema = workflowParamsSchema.extend({
  number: z.coerce.number().int().min(1).max(999_999_999),
});

const name = z
  .string()
  .max(200)
  .refine((value) => !value.includes("\0"), "Holds a NUL.");
export const workflowCreationSchema = z.strictObject({
  name: name.optional(),
  document: workflowSchema,
  publish: z.boolean().optional().meta({
    description:
      "true: publish it at once. If that is refused, nothing is created.",
  }),
});
const change = z.strictObject({
  version: versionField,
  name: name.optional(),
  document: workflowSchema.optional().meta({
    description:
      "Takes the place of the draft. A step without position keeps the one of the step with its id.",
  }),
});
const isChange = (sent: { name?: string | undefined; document?: unknown }) =>
  (sent.name ?? sent.document) !== undefined;
export const workflowChangeSchema = change.refine(
  isChange,
  "Send name or document.",
);
/** As the route reads it, which reads the document apart to name what is wrong with it. */
export const workflowChangeBodySchema = change
  .extend({ document: z.unknown().optional() })
  .refine(isChange, "Send name or document.");
export const workflowPublicationSchema = z.strictObject({
  version: versionField,
});
export const workflowSwitchSchema = z.strictObject({
  version: versionField,
  active: z.boolean().meta({ description: "false switches it off." }),
});

const directorySchema = z.object({
  kinds: z.array(z.object({ kind: z.string(), help: z.string() })),
  types: z.array(z.looseObject({ type: z.string(), label: z.string() })),
  areas: z.array(z.object({ area: z.string(), label: z.string() })),
  steps: z.array(
    z.looseObject({
      type: z.string(),
      kind: z.enum(["trigger", "control", "action"]),
      area: z.string(),
      places: z.array(placeKind),
      label: z.string(),
      help: z.string(),
      settings: z.array(
        z.looseObject({
          name: z.string(),
          kind: z.string(),
          label: z.string(),
        }),
      ),
      outlets: z.array(z.looseObject({})),
      data: z.array(z.looseObject({ name: z.string(), label: z.string() })),
    }),
  ),
});

const MANAGE = "Needs the permission to manage the place.";
const WRITE = `${MANAGE} A token needs the level manage for the area of the place besides its right.`;
const page = (item: z.ZodObject) =>
  z.object({ data: z.array(item.partial()), nextCursor });
const WORKFLOW = "/api/v1/workflows/{workflowId}";

const PLACES: {
  kind: PlaceKind;
  noun: string;
  path: string;
  params: Endpoint["params"];
}[] = [
  {
    kind: "project",
    noun: "project",
    path: "/api/v1/projects/{projectId}",
    params: projectParamsSchema,
  },
  {
    kind: "base",
    noun: "base",
    path: "/api/v1/bases/{baseId}",
    params: baseParamsSchema,
  },
  {
    kind: "teamspace",
    noun: "teamspace",
    path: "/api/v1/teamspaces/{teamspaceId}",
    params: teamspaceParamsSchema,
  },
  {
    kind: "personal",
    noun: "personal area",
    path: "/api/v1/personal-areas/{personalId}",
    params: personalParamsSchema,
  },
];

const placeEndpoints = PLACES.flatMap(({ noun, path, params }): Endpoint[] => [
  {
    method: "GET",
    path: `${path}/workflows`,
    summary: `The workflows of a ${noun}`,
    description: `The oldest first, without their steps. Rules are workflows too. ${MANAGE}`,
    params,
    query: workflowListQuerySchema,
    responses: { 200: page(workflowStateSchema) },
  },
  {
    method: "POST",
    path: `${path}/workflows`,
    right: "automate",
    summary: `Add a workflow to a ${noun}`,
    description: `It starts as a draft that does nothing. At most ${MAX_AUTOMATIONS} per place, a document has at most ${MAX_WORKFLOW_BYTES} bytes. Positions are not needed. The types of steps and what they take are in GET /api/v1/workflow-directory. A document that is no workflow answers 400 naming step and path. The answer tells what is still missing to publish it. With publish it is published at once, and 422 workflow_incomplete with workflowFindings if it cannot. ${WRITE}`,
    params,
    body: workflowCreationSchema,
    responses: { 201: workflowWrittenSchema },
    errors: [409, 422],
  },
  {
    method: "GET",
    path: `${path}/trash/workflows`,
    summary: `The deleted workflows of a ${noun}`,
    description: `The last deleted one first. ${MANAGE}`,
    params,
    query: workflowTrashListQuerySchema,
    responses: { 200: page(z.object(trashedShape)) },
  },
]);

export const workflowsEndpoints: Endpoint[] = [
  ...placeEndpoints,
  {
    method: "GET",
    path: "/api/v1/workspaces/{workspaceId}/workflows",
    summary: "The workflows of a workspace",
    description:
      "Those of all places that the account manages, the oldest first, without their steps. Personal areas of others are never among them.",
    params: workspaceParamsSchema,
    query: workflowListQuerySchema,
    responses: { 200: page(workflowStateSchema) },
  },
  {
    method: "GET",
    path: "/api/v1/workflow-directory",
    summary: "What workflows can be made of",
    description:
      "Triggers and steps with their settings, ways out and the data that later steps can use.",
    responses: { 200: directorySchema },
  },
  {
    method: "GET",
    path: WORKFLOW,
    summary: "A workflow",
    description: `The draft, or what runs when there is no draft. ${MANAGE}`,
    params: workflowParamsSchema,
    query: positionsQuerySchema,
    responses: { 200: workflowDetailSchema },
  },
  {
    method: "PATCH",
    path: WORKFLOW,
    right: "automate",
    summary: "Rename a workflow or change its draft",
    description: `The name counts at once, the document only once it is published. What runs goes on. ${WRITE}`,
    params: workflowParamsSchema,
    body: workflowChangeSchema,
    responses: { 200: workflowWrittenSchema },
    errors: [409],
    versioned: true,
  },
  {
    method: "DELETE",
    path: WORKFLOW,
    right: "automate",
    summary: "Move a workflow to the trash",
    description: `With its log and versions. What still waits is dropped. Needs the version in If-Match. ${WRITE}`,
    params: workflowParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${WORKFLOW}/publish`,
    right: "automate",
    summary: "Publish the draft",
    description: `From then on it runs, acting for this account. The first time it is switched on, later one that is off stays off. 422 workflow_incomplete with workflowFindings when something is missing, 400 when what it names cannot be used by this account, 409 without a draft. ${WRITE}`,
    params: workflowParamsSchema,
    body: workflowPublicationSchema,
    responses: { 200: workflowStateSchema },
    errors: [409, 422],
    versioned: true,
  },
  {
    method: "POST",
    path: `${WORKFLOW}/switch`,
    right: "automate",
    summary: "Switch a workflow on or off",
    description: `From then on it acts for this account. 409 when it was never published, 400 when what it names cannot be used. ${WRITE}`,
    params: workflowParamsSchema,
    body: workflowSwitchSchema,
    responses: { 200: workflowStateSchema },
    errors: [409],
    versioned: true,
  },
  {
    method: "POST",
    path: `${WORKFLOW}/restore`,
    right: "automate",
    summary: "Restore a workflow from the trash",
    description: `It comes back switched off. 409 when the place has as many as it takes or its button has another one. ${WRITE}`,
    params: workflowParamsSchema,
    responses: { 200: workflowStateSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${WORKFLOW}/versions`,
    summary: "What was published of a workflow",
    description: `The latest first. ${MANAGE}`,
    params: workflowParamsSchema,
    query: workflowVersionListQuerySchema,
    responses: { 200: page(z.object(publication)) },
  },
  {
    method: "GET",
    path: `${WORKFLOW}/versions/{number}`,
    summary: "One published version",
    description: MANAGE,
    params: workflowVersionParamsSchema,
    query: positionsQuerySchema,
    responses: { 200: z.object({ ...publication, document }) },
  },
];
