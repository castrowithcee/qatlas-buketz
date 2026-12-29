import { z } from "zod";
import {
  AUTOMATION_EVENT,
  BASE_WEBHOOK_EVENTS,
  MAX_WEBHOOKS,
  PAUSE_REASONS,
  TEST_EVENT,
} from "@/lib/webhooks/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import {
  DELIVERY_CORE_FIELDS,
  deliverySchema,
  WEBHOOK_CORE_FIELDS,
  WEBHOOK_OUTLIVES,
  WEBHOOK_SENDING,
  webhookSchema,
  webhookSecret,
  webhookUrl,
} from "./automatisierung";
import { baseParamsSchema } from "./zugriff";

const events = z.array(z.enum(BASE_WEBHOOK_EVENTS)).min(1).meta({
  description:
    "entry.created, entry.changed, entry.deleted (into the trash), entry.restored and entry.commented. Everything that one request or rule changes in an entry is one entry.changed. Creating an entry with its values and links is only entry.created, and an entry that goes with its table raises nothing. Neither do a new order, a new description and results of formulas that are only calculated anew.",
});
const tableIds = z.array(z.uuid()).min(1).nullable().meta({
  description:
    "Only what happens in these tables of the base, null for all of them.",
});
const shownTableIds = z.array(z.uuid()).nullable().meta({
  description:
    "Null for all tables of the base. One in the trash stays here and rests. One that is deleted for good is taken out, and an empty list raises nothing.",
});

const hookSchema = webhookSchema
  .omit({ projectId: true, events: true, pauseReason: true })
  .extend({
    baseId: z.uuid(),
    events,
    tableIds: shownTableIds,
    pauseReason: z.enum(PAUSE_REASONS).nullable().meta({
      description:
        "manual: by a manager. failing: the receiver accepted nothing for too long. access_lost: the account may not manage the base any more. Null while active.",
    }),
  });
const baseDeliverySchema = deliverySchema
  .omit({ event: true, status: true })
  .extend({
    event: z.enum([...BASE_WEBHOOK_EVENTS, AUTOMATION_EVENT, TEST_EVENT]).meta({
      description: `${AUTOMATION_EVENT}: a rule of the base sent it, whatever events and tables the webhook is for.`,
    }),
    status: deliverySchema.shape.status.meta({
      description:
        "canceled: before it was sent, the webhook was paused or passed to another account, or the entry was deleted for good.",
    }),
  });

export const BASE_WEBHOOK_CORE_FIELDS = [
  ...WEBHOOK_CORE_FIELDS,
  "tableIds",
] as const;
export const baseWebhookListQuerySchema = listQuery(
  Object.keys(hookSchema.shape),
  BASE_WEBHOOK_CORE_FIELDS,
);
export const baseDeliveryListQuerySchema = listQuery(
  Object.keys(baseDeliverySchema.shape),
  DELIVERY_CORE_FIELDS,
);
export const baseWebhookParamsSchema = baseParamsSchema.extend({
  webhookId: z.uuid(),
});
export const baseWebhookCreationSchema = z.strictObject({
  url: webhookUrl,
  events,
  tableIds: tableIds.optional(),
});
export const baseWebhookChangeSchema = z
  .strictObject({
    version: versionField,
    url: webhookUrl.optional(),
    events: events.optional(),
    tableIds: tableIds.optional(),
    active: z.boolean().optional().meta({
      description: "false pauses the webhook, true resumes it.",
    }),
  })
  .refine(
    (change) =>
      change.tableIds !== undefined ||
      (change.url ?? change.events ?? change.active) !== undefined,
    "Send at least one change besides 'version'.",
  );

const WEBHOOKS = "/api/v1/bases/{baseId}/webhooks";
const WEBHOOK = `${WEBHOOKS}/{webhookId}`;
const RIGHTS =
  "Needs the permission to manage the base, and of a token the level manage for bases.";
const nextCursor = z.string().nullable();

export const baseWebhookEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: WEBHOOKS,
    right: "automate",
    summary: "The webhooks of a base",
    description: `The oldest first. ${RIGHTS}`,
    params: baseParamsSchema,
    query: baseWebhookListQuerySchema,
    responses: {
      200: z.object({ data: z.array(hookSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: WEBHOOKS,
    right: "automate",
    summary: "Add a webhook to a base",
    description: [
      `Sends the chosen events of the entries of the base to the address, as JSON with POST. ${RIGHTS} At most ${MAX_WEBHOOKS} per base.`,
      WEBHOOK_OUTLIVES,
      "The body has version (1), id, type, timestamp and data with base, table, entry as { id, name }, actor and, depending on the type, changes and automation or comment. changes is empty for every type but entry.changed. automation is { id } of the rule that made the change, or null.",
      "Each of the changes has field as { id, name }. With oldValue and newValue as in the values of an entry, null for an empty one. For links and files instead with added and removed, lists of ids, and hidden as { added, removed }, the number of further ones that the account of the webhook does not see.",
      `A rule of the base whose action names the webhook sends ${AUTOMATION_EVENT}, whatever events and tables are chosen here, with automation as { id }. The actor is the account of the rule then.`,
      ...WEBHOOK_SENDING,
      "An import raises no events. While the base is in the trash the webhook rests, and what waited goes out when it is back.",
    ].join("\n\n"),
    params: baseParamsSchema,
    body: baseWebhookCreationSchema,
    responses: { 201: hookSchema.extend(webhookSecret) },
    errors: [409],
  },
  {
    method: "PATCH",
    path: WEBHOOK,
    right: "automate",
    summary: "Change, pause or resume a webhook of a base",
    description: `${RIGHTS} From then on the webhook runs for this account, and within the restriction of the token that made the change. A pause drops what still waits, and so does the change of the account or to another token.`,
    params: baseWebhookParamsSchema,
    body: baseWebhookChangeSchema,
    responses: { 200: hookSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: WEBHOOK,
    right: "automate",
    summary: "Delete a webhook of a base with its log",
    description: `${RIGHTS} Needs the version in If-Match.`,
    params: baseWebhookParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${WEBHOOK}/test`,
    right: "automate",
    summary: "Send a test message to a webhook of a base",
    description: `Of the type ${TEST_EVENT}, once, also while the webhook is paused. The answer is the entry in the log, which tells the result shortly afterwards. ${RIGHTS}`,
    params: baseWebhookParamsSchema,
    responses: { 201: baseDeliverySchema },
  },
  {
    method: "GET",
    path: `${WEBHOOK}/deliveries`,
    right: "automate",
    summary: "The log of a webhook of a base",
    description: `One entry per event with its last attempt, the last event first, for 30 days. ${RIGHTS}`,
    params: baseWebhookParamsSchema,
    query: baseDeliveryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(baseDeliverySchema.partial()),
        nextCursor,
      }),
    },
  },
];
