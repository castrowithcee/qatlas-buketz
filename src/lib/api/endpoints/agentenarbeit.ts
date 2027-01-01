import { z } from "zod";
import {
  CLAIM_DEFAULT_MINUTES,
  CLAIM_MAX_MINUTES,
} from "@/lib/agent-work/rules";
import { INSTRUCTIONS_MAX_LENGTH } from "@/lib/instructions/text";
import type { Endpoint } from "../contract";
import { anyOf } from "../params";
import { fieldsParam } from "../query";
import {
  claimSchema,
  taskParamsSchema,
  TASK_FIELD_NAMES,
  taskContextShape,
  taskQuerySchema,
  taskSchema,
} from "./aufgaben";

export const claimDurationSchema = z.strictObject({
  minutes: z
    .int()
    .min(1)
    .max(CLAIM_MAX_MINUTES)
    .default(CLAIM_DEFAULT_MINUTES)
    .meta({
      description: `How long the claim lasts from now, 1 to ${CLAIM_MAX_MINUTES}. Default ${CLAIM_DEFAULT_MINUTES}.`,
    }),
});

const assigneeValue = z.union([z.enum(["me", "none"]), z.uuid()]);
const agentValue = z.enum(["me", "none"]);
const FILTERS = {
  project: "Only tasks of these projects.",
  type: "Only tasks of these types.",
  label: "Only tasks with one of these labels.",
  assignee:
    "Only tasks assigned to these accounts: me for the own account, none for nobody, or an account id.",
  agent:
    "me: only tasks for the agent of the token, none: only those without an agent. Default both. A task for another agent is never the next one. A session has no agent.",
};
export const nextTaskQuerySchema = taskQuerySchema.extend({
  project: anyOf(z.uuid(), FILTERS.project),
  type: anyOf(z.uuid(), FILTERS.type),
  label: anyOf(z.uuid(), FILTERS.label),
  assignee: anyOf(assigneeValue, FILTERS.assignee),
  agent: anyOf(agentValue, FILTERS.agent),
  fields: fieldsParam(
    [...TASK_FIELD_NAMES, "workspaceId", "names"],
    TASK_FIELD_NAMES,
  ),
});
const oneOf = <T extends z.ZodType>(value: T, description: string) =>
  z.array(value).min(1).max(50).optional().meta({ description });
export const nextTaskClaimSchema = claimDurationSchema.extend({
  ...taskQuerySchema.shape,
  project: oneOf(z.uuid(), FILTERS.project),
  type: oneOf(z.uuid(), FILTERS.type),
  label: oneOf(z.uuid(), FILTERS.label),
  assignee: oneOf(assigneeValue, FILTERS.assignee),
  agent: oneOf(agentValue, FILTERS.agent),
});
const INSTRUCTIONS = "/api/v1/me/instructions";
const instructionsSourceSchema = z.object({
  source: z.enum(["workspace", "project", "agent"]),
  id: z.uuid().meta({ description: "Of the workspace, project or agent." }),
  name: z.string(),
  workspace: z.object({ id: z.uuid(), name: z.string() }).nullable().meta({
    description:
      "They apply to work in this workspace, those of a project to work in that project alone. null for those of the agent, which apply everywhere.",
  }),
  version: z.int().meta({
    description: "Goes up with every change of the text.",
  }),
});

export const instructionsQuerySchema = z.strictObject({
  project: anyOf(
    z.uuid(),
    "The projects you work in, with the workspaces they belong to. One you do not see is left out.",
  ),
  workspace: anyOf(
    z.uuid(),
    "Workspaces you work in. Without project and workspace the answer has every workspace you reach and no project.",
  ),
});
export const instructionsSchema = z.object({
  precedence: z.string().meta({ description: "How to read them together." }),
  next: z.string().meta({
    description: "How to get those of the projects you work in.",
  }),
  instructions: z
    .array(
      instructionsSourceSchema.extend({
        text: z.string().meta({
          description: `Plain text, at most ${INSTRUCTIONS_MAX_LENGTH} characters.`,
        }),
      }),
    )
    .meta({
      description:
        "From the general to the specific: workspaces, projects, the agent. Only those with a text.",
    }),
});

const nextTaskSchema = z.object({
  task: taskSchema
    .extend(taskContextShape)
    .partial()
    .nullable()
    .meta({ description: "null when there is nothing to do." }),
  instructions: z.array(instructionsSourceSchema).meta({
    description: `Which instructions apply to work on the task, without their texts: of its workspace, of each of its projects that you see, and of the calling agent. If you do not hold one in this version, read GET ${INSTRUCTIONS} with the projects. Empty without a task.`,
  }),
});

const NEXT_TASK = "/api/v1/next-task";
const EXECUTABLE =
  "A task counts when its status has the category open, it is not a milestone, no open task blocks it, no task directly below it is open, also not one the account does not see, nobody has claimed it, no other agent is to do it, nobody has changed its description in person within the last two minutes and the account may edit it. The highest priority comes first, then the earliest deadline, tasks without one last, then the oldest task.";

const CLAIM = "/api/v1/tasks/{taskId}/claim";
const CLAIMANT =
  "For whoever claimed it: the same token, or the account in person, also for its agents. Everybody else needs the permission to manage a project of the task. 404 when nobody has claimed the task.";

export const agentenarbeitEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: INSTRUCTIONS,
    summary: "The instructions for the calling agent",
    description:
      "Read them before you start to work, and follow them. People write them for a workspace, for a project and for a single agent. All of them apply together. Where they contradict each other the more specific one counts: agent before project before workspace. Only of what you may read, anything else is left out without a word. With a session there are none of an agent.",
    query: instructionsQuerySchema,
    revalidates: true,
    responses: { 200: instructionsSchema },
  },
  {
    method: "GET",
    path: NEXT_TASK,
    summary: "Read the next task to work on",
    description: `${EXECUTABLE} Changes nothing, so another agent may get the same task: use POST to claim it in the same step.`,
    query: nextTaskQuerySchema,
    responses: { 200: nextTaskSchema },
  },
  {
    method: "POST",
    path: NEXT_TASK,
    summary: "Claim the next task to work on",
    description: `${EXECUTABLE} Chooses and claims in one step, so no two calls get the same task. Extend and release the claim like any other.`,
    body: nextTaskClaimSchema,
    responses: { 200: nextTaskSchema },
  },
  {
    method: "POST",
    path: CLAIM,
    summary: "Claim a task",
    description:
      "Before working on it. Needs the permission to edit the task. Also claims one whose description somebody is writing. 409 task_claimed while a claim is active, also one of the same token. 409 other_agent for an agent when the field agent of the task names another one. A claim ends when it expires, when it is released, and at once when its claimant may no longer edit the task. The version of the task stays.",
    params: taskParamsSchema,
    body: claimDurationSchema,
    responses: { 201: claimSchema },
    errors: [409],
  },
  {
    method: "PATCH",
    path: CLAIM,
    summary: "Extend a claim",
    description: `Sets a new end, counted from now. ${CLAIMANT}`,
    params: taskParamsSchema,
    body: claimDurationSchema,
    responses: { 200: claimSchema },
  },
  {
    method: "DELETE",
    path: CLAIM,
    summary: "Release a claim",
    description: CLAIMANT,
    params: taskParamsSchema,
    responses: { 204: null },
  },
];
