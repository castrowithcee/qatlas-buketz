import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import { BUTTON_RUN_REASONS } from "@/lib/automations/base-rules";
import { AUTOMATION_RUN_STATUSES } from "@/lib/automations/rules";
import type { Endpoint } from "../contract";
import { baseParamsSchema } from "./zugriff";

export const buttonParamsSchema = baseParamsSchema.extend({
  tableId: z.uuid(),
  entryId: z.uuid(),
  fieldId: z.uuid(),
});
export const buttonRunParamsSchema = buttonParamsSchema.extend({
  runId: z.uuid(),
});

const status = z.enum(AUTOMATION_RUN_STATUSES);
export const pressedSchema = z.object({ id: z.uuid(), status });
export const buttonRunSchema = z.object({
  id: z.uuid(),
  status,
  reason: z.enum(BUTTON_RUN_REASONS).nullable().meta({
    description:
      "nothing_to_do: done without effect. entry_unavailable: the entry is gone. not_possible: the rule could not be carried out. Null otherwise.",
  }),
});
const BUTTON =
  "/api/v1/bases/{baseId}/tables/{tableId}/entries/{entryId}/buttons/{fieldId}";
const RIGHTS = "Needs the permission to edit in the base, a token may too.";

export const baseButtonEndpoints: Endpoint[] = [
  {
    method: "POST",
    path: `${BUTTON}/press`,
    summary: "Press a button of an entry",
    description: `${RIGHTS} Queues the rule of the button for this entry, which then acts for the account of the rule. While one for the same rule and entry waits, or for five seconds after a press, the answer is that run. A button without a rule, or with one that is switched off, rests or cannot act, answers 409 button_unavailable. ${BASE_NOT_PROTECTED}`,
    params: buttonParamsSchema,
    responses: { 200: pressedSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: `${BUTTON}/runs/{runId}`,
    summary: "What became of a press",
    description: `${RIGHTS} Only for a run that a press of this account was answered with, every other one is 404.`,
    params: buttonRunParamsSchema,
    responses: { 200: buttonRunSchema },
  },
];
