import { z } from "zod";
import {
  AUTOMATION_EVENT,
  DELIVERY_ERRORS,
  DELIVERY_STATUSES,
  MAX_WEBHOOKS,
  PAUSE_REASONS,
  TEST_EVENT,
  WEBHOOK_EVENTS,
  WEBHOOK_URL_MAX_LENGTH,
} from "@/lib/webhooks/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import { projectParamsSchema } from "./zugriff";

const url = z.string().meta({
  description: `http or https, without credentials, at most ${WEBHOOK_URL_MAX_LENGTH} characters. Addresses in private networks and on the server are refused unless its operator allows them. Redirects are not followed.`,
});
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).meta({
  description:
    "task.updated is every change of a task that has no event of its own: a change of the status only raises task.status_changed, one of custom fields only task.field_changed. What people write in a description within a few minutes arrives as one change, of who wrote last, as soon as it is in the history of the task.",
});
const time = z.string().meta({ description: "ISO 8601 in UTC." });

const webhookSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  url,
  events,
  active: z.boolean(),
  pauseReason: z.enum(PAUSE_REASONS).nullable().meta({
    description:
      "manual: by a manager. failing: the receiver accepted nothing for too long. access_lost: the account may not manage the project any more. Null while active.",
  }),
  pausedAt: time.nullable(),
  account: z.object({ id: z.uuid(), name: z.string() }).meta({
    description:
      "The account the webhook runs for: who created it or changed it last. It only sends what this account may read.",
  }),
  createdAt: time,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the webhook." }),
});

const deliverySchema = z.object({
  id: z.uuid().meta({
    description: "The id the receiver gets in the header webhook-id.",
  }),
  event: z.enum([...WEBHOOK_EVENTS, AUTOMATION_EVENT, TEST_EVENT]).meta({
    description: `${AUTOMATION_EVENT}: a rule of the project sent it, whatever events the webhook is for.`,
  }),
  status: z.enum(DELIVERY_STATUSES).meta({
    description:
      "canceled: before it was sent, the webhook was paused or passed to another account, or its account lost access to the task.",
  }),
  attempts: z.int(),
  responseStatus: z.int().nullable().meta({
    description: "HTTP status of the last answer, null without one.",
  }),
  durationMs: z.int().nullable(),
  error: z.enum(DELIVERY_ERRORS).nullable().meta({
    description:
      "Why the last attempt failed. address: the name does not exist or its address is not allowed.",
  }),
  createdAt: time,
  attemptedAt: time.nullable(),
  nextAttemptAt: time.nullable(),
});

export const WEBHOOK_CORE_FIELDS = [
  "id",
  "url",
  "events",
  "active",
  "version",
] as const;
export const webhookListQuerySchema = listQuery(
  Object.keys(webhookSchema.shape),
  WEBHOOK_CORE_FIELDS,
);
export const DELIVERY_CORE_FIELDS = [
  "id",
  "event",
  "status",
  "attempts",
  "responseStatus",
  "durationMs",
  "error",
  "createdAt",
] as const;
export const deliveryListQuerySchema = listQuery(
  Object.keys(deliverySchema.shape),
  DELIVERY_CORE_FIELDS,
);

const number = z.string().regex(/^\d{1,18}$/);
export const webhookCursorSchema = z.object({ key: number, id: z.uuid() });
export const deliveryCursorSchema = z.object({ seq: number });

export const webhookParamsSchema = projectParamsSchema.extend({
  webhookId: z.uuid(),
});
export const webhookCreationSchema = z.strictObject({ url, events });
export const webhookChangeSchema = z
  .strictObject({
    version: versionField,
    url: url.optional(),
    events: events.optional(),
    active: z.boolean().optional().meta({
      description: "false pauses the webhook, true resumes it.",
    }),
  })
  .refine(
    ({ url, events, active }) => (url ?? events ?? active) !== undefined,
    "Send at least one change besides 'version'.",
  );

const WEBHOOKS = "/api/v1/projects/{projectId}/webhooks";
const WEBHOOK = `${WEBHOOKS}/{webhookId}`;
const RIGHTS =
  "Needs the permission to manage the project and a signed-in person, a token answers 403.";

export const automatisierungEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: WEBHOOKS,
    summary: "The webhooks of a project",
    description: `The oldest first. ${RIGHTS}`,
    params: projectParamsSchema,
    query: webhookListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(webhookSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: WEBHOOKS,
    summary: "Add a webhook",
    description: [
      `Sends the chosen events of the project to the address, as JSON with POST. ${RIGHTS} At most ${MAX_WEBHOOKS} per project.`,
      "The body has version (1), id, type, timestamp and data with project, task, actor and, depending on the type, changes (field, oldValue, newValue as in the history of the task) or comment.",
      `A rule of the project whose action names the webhook sends ${AUTOMATION_EVENT}, whatever events are chosen here, with automation as { id }. The actor is the account of the rule then.`,
      "Signed as in Standard Webhooks: webhook-signature holds v1, a comma and the Base64 of HMAC-SHA256 over '<webhook-id>.<webhook-timestamp>.<body>'. The key is the Base64 value behind whsec_ in the secret.",
      "Any 2xx within 10 seconds counts as received. Otherwise the message is sent again up to nine times over about 16 hours, with the same webhook-id. After ten failed attempts in a row the webhook is paused. The order of the messages is not guaranteed.",
    ].join("\n\n"),
    params: projectParamsSchema,
    body: webhookCreationSchema,
    responses: {
      201: webhookSchema.extend({
        secret: z.string().nullable().meta({
          description:
            "Shown this once. Null when the request is repeated with the same Idempotency-Key.",
        }),
      }),
    },
    errors: [409],
  },
  {
    method: "PATCH",
    path: WEBHOOK,
    summary: "Change, pause or resume a webhook",
    description: `${RIGHTS} From then on the webhook runs for this account. A pause drops what still waits, and so does the change of the account.`,
    params: webhookParamsSchema,
    body: webhookChangeSchema,
    responses: { 200: webhookSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: WEBHOOK,
    summary: "Delete a webhook with its log",
    description: `${RIGHTS} Needs the version in If-Match.`,
    params: webhookParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${WEBHOOK}/test`,
    summary: "Send a test message",
    description: `Of the type ${TEST_EVENT}, once, also while the webhook is paused. The answer is the entry in the log, which tells the result shortly afterwards. ${RIGHTS}`,
    params: webhookParamsSchema,
    responses: { 201: deliverySchema },
  },
  {
    method: "GET",
    path: `${WEBHOOK}/deliveries`,
    summary: "The log of a webhook",
    description: `One entry per event with its last attempt, the last event first, for 30 days. ${RIGHTS}`,
    params: webhookParamsSchema,
    query: deliveryListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(deliverySchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
];
