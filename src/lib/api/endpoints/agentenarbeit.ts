import { z } from "zod";
import {
  CLAIM_DEFAULT_MINUTES,
  CLAIM_MAX_MINUTES,
} from "@/lib/agent-work/rules";
import type { Endpoint } from "../contract";
import { claimSchema, taskParamsSchema } from "./aufgaben";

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

const CLAIM = "/api/v1/tasks/{taskId}/claim";
const CLAIMANT =
  "For whoever claimed it: the same token, or the account in person, also for its agents. Everybody else needs the permission to manage a project of the task. 404 when nobody has claimed the task.";

export const agentenarbeitEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: CLAIM,
    summary: "Claim a task",
    description:
      "Before working on it. Needs the permission to edit the task. 409 task_claimed while a claim is active, also one of the same token. A claim ends when it expires, when it is released, and at once when its claimant may no longer edit the task. The version of the task stays.",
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
