import { z } from "zod";
import {
  AUTOMATION_PAUSE_REASONS,
  AUTOMATION_RUN_STATUSES,
  CANCEL_REASONS,
  FAILURE_REASONS,
  MAX_AUTOMATIONS,
  NOTHING_TO_DO,
  PLACEHOLDERS,
  SETTABLE_FIELDS,
  TRIGGER_FIELDS,
  TRIGGER_TYPES,
} from "@/lib/automations/rules";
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
import { shortIdField } from "./aufgaben";
import { projectParamsSchema } from "./zugriff";

export const webhookUrl = z.string().meta({
  description: `http or https, without credentials, at most ${WEBHOOK_URL_MAX_LENGTH} characters. Addresses in private networks and on the server are refused unless its operator allows them. Redirects are not followed.`,
});
const events = z.array(z.enum(WEBHOOK_EVENTS)).min(1).meta({
  description:
    "task.updated is every change of a task that has no event of its own: a change of the status only raises task.status_changed, one of custom fields only task.field_changed. What people write in a description within a few minutes arrives as one change, of who wrote last, as soon as it is in the history of the task.",
});
export const time = z.string().meta({ description: "ISO 8601 in UTC." });
const setUpWith = z.string().nullable();

export const webhookSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  url: webhookUrl,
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
  tokenName: setUpWith.meta({
    description:
      "The name of the agent whose token created the webhook or changed it last, null when a person did. Then it only sends what lies within the restriction of the token, also once that has ended. A person who only pauses and resumes it leaves it like this.",
  }),
  createdAt: time,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the webhook." }),
});

export const deliverySchema = z.object({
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
export const webhookCreationSchema = z.strictObject({
  url: webhookUrl,
  events,
});
export const webhookChangeSchema = z
  .strictObject({
    version: versionField,
    url: webhookUrl.optional(),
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
  "Needs the permission to manage the project, and of a token the level manage for projects.";
/** What outlives a token, for a webhook and for a rule. */
export const WEBHOOK_OUTLIVES =
  "It goes on when the token with which it was added ends or is revoked, but never tells of places outside the restriction of that token.";
export const RULE_OUTLIVES =
  "A token can only set up what it could do itself: what the action names has to be within its levels and its restriction, also what is already in a rule that it changes or switches on. The rule goes on when the token ends or is revoked.";

/** How messages are signed and sent, the same for every webhook. */
export const WEBHOOK_SENDING = [
  "Signed as in Standard Webhooks: webhook-signature holds v1, a comma and the Base64 of HMAC-SHA256 over '<webhook-id>.<webhook-timestamp>.<body>'. The key is the Base64 value behind whsec_ in the secret.",
  "Any 2xx within 10 seconds counts as received. Otherwise the message is sent again up to nine times over about 16 hours, with the same webhook-id. After ten failed attempts in a row the webhook is paused. The order of the messages is not guaranteed.",
];
export const webhookSecret = {
  secret: z.string().nullable().meta({
    description:
      "Shown this once. Null when the request is repeated with the same Idempotency-Key.",
  }),
};

const triggerValue = z.unknown().optional().meta({
  description:
    "Only a change to this value counts, null only one that empties the field. Without it every change counts. For labels and fields with several options a single one of them, which has to be new.",
});
const automationTrigger = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.enum([
      "task.created",
      "task.planned_reached",
      "task.deadline_reached",
    ]),
  }),
  z.strictObject({
    type: z.literal("task.status_changed"),
    value: triggerValue,
  }),
  z.strictObject({
    type: z.literal("task.field_changed"),
    field: z.string().meta({
      description: `${TRIGGER_FIELDS.join(", ")} or customFields.<field id>.`,
    }),
    value: triggerValue,
  }),
]);
const setField = {
  type: z.literal("set_field"),
  field: z.string().meta({
    description: `${SETTABLE_FIELDS.join(", ")} or customFields.<field id>.`,
  }),
  value: z.unknown().meta({
    description:
      "As in a change of the task. labels replaces those of the task.",
  }),
};
const newTask = {
  type: z.literal("create_task"),
  title: z.string().meta({
    description: `May hold ${PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}: the title of the task that set the rule off, the name of the project of the rule and the day.`,
  }),
};
const notify = {
  type: z.literal("notify"),
  accountId: z.uuid().nullable().meta({
    description: "Null for whoever is responsible for the task then.",
  }),
};
const webhookCall = { type: z.literal("call_webhook") };
const automationAction = z.discriminatedUnion("type", [
  z.strictObject(setField),
  z.strictObject({ ...newTask, projectId: z.uuid() }),
  z.strictObject(notify),
  z.strictObject({ ...webhookCall, webhookId: z.uuid() }),
]);
const hidden = "Null when this account does not see it.";
const shownAction = z.discriminatedUnion("type", [
  z.object(setField),
  z.object({
    ...newTask,
    projectId: z.uuid().nullable().meta({ description: hidden }),
  }),
  z.object(notify),
  z.object({
    ...webhookCall,
    webhookId: z.uuid().nullable().meta({ description: hidden }),
  }),
]);

export const RUNNING_PART =
  "Of what is published. Null when nothing is, or when a rule has no such part.";
export const automationSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  name: z
    .string()
    .meta({ description: "Of the workflow, empty for most rules." }),
  readOnly: z.boolean().meta({
    description:
      "True for a workflow of the project that is more than a rule or has changes that are not published. Here it can only be switched off and on and deleted.",
  }),
  trigger: automationTrigger.nullable().meta({ description: RUNNING_PART }),
  action: shownAction.nullable().meta({ description: RUNNING_PART }),
  active: z.boolean(),
  pauseReason: z.enum(AUTOMATION_PAUSE_REASONS).nullable().meta({
    description:
      "manual: by a manager, also once one changes a halted rule without switching it on. access_lost: the account may not manage the project any more. field_unavailable, project_unavailable, webhook_unavailable: what the rule names is gone, archived or out of reach of the account. Null while active.",
  }),
  pausedAt: time.nullable(),
  account: z.object({ id: z.uuid(), name: z.string() }).meta({
    description:
      "The account the rule acts for: who created it or changed it last.",
  }),
  tokenName: setUpWith.meta({
    description:
      "The name of the agent whose token created the rule or changed it last, null when a person did. A person who only switches it off and on leaves it like this.",
  }),
  lastRun: z
    .object({ status: z.enum(["done", "failed"]), finishedAt: time })
    .nullable(),
  createdAt: time,
  version: z
    .int()
    .meta({ description: "Needed to change or remove the rule." }),
});

export const runSchema = z.object({
  id: z.uuid(),
  status: z.enum(AUTOMATION_RUN_STATUSES),
  reason: z
    .enum([
      ...AUTOMATION_PAUSE_REASONS,
      ...CANCEL_REASONS,
      ...FAILURE_REASONS,
      ...NOTHING_TO_DO,
    ])
    .nullable()
    .meta({
      description: [
        `canceled: the pause reason, or ${CANCEL_REASONS.join(", ")}. import and automation: the date had come already when an import brought it or a rule opened the task again. at_rest: the project was in the trash or archived.`,
        "failed: task_unavailable (in the trash, gone from the project or out of reach), not_editable, missing_fields (required fields), value_unavailable, recipient_unavailable, webhook_paused, or error (tried again up to five times first).",
        "done without effect: unchanged (the field had the value), no_recipient (nobody is responsible). Null otherwise.",
      ].join(" "),
    }),
  object: z
    .object({
      type: z.literal("task"),
      id: z.uuid(),
      shortId: shortIdField,
      title: z.string(),
    })
    .nullable()
    .meta({
      description:
        "What set the rule off, null once this account does not see it.",
    }),
  happenedAt: time.meta({
    description:
      "When the change was, or from when on the date counts as reached.",
  }),
  finishedAt: time.nullable().meta({ description: "Null while it waits." }),
});

export const AUTOMATION_CORE_FIELDS = [
  "id",
  "name",
  "readOnly",
  "trigger",
  "action",
  "active",
  "pauseReason",
  "version",
] as const;
export const automationListQuerySchema = listQuery(
  Object.keys(automationSchema.shape),
  AUTOMATION_CORE_FIELDS,
);
export const RUN_CORE_FIELDS = [
  "id",
  "status",
  "reason",
  "object",
  "happenedAt",
] as const;
export const runListQuerySchema = listQuery(
  Object.keys(runSchema.shape),
  RUN_CORE_FIELDS,
);
export const automationCursorSchema = z.object({ key: number, id: z.uuid() });
export const runCursorSchema = z.object({ seq: number });

export const automationParamsSchema = projectParamsSchema.extend({
  automationId: z.uuid(),
});
export const automationCreationSchema = z.strictObject({
  trigger: automationTrigger,
  action: automationAction,
});
export const automationChangeSchema = z
  .strictObject({
    version: versionField,
    trigger: automationTrigger.optional(),
    action: automationAction.optional(),
    active: z.boolean().optional().meta({
      description: "false switches the rule off, true on.",
    }),
  })
  .refine(
    ({ trigger, action, active }) =>
      (trigger ?? action ?? active) !== undefined,
    "Send at least one change besides 'version'.",
  );

const AUTOMATIONS = "/api/v1/projects/{projectId}/automations";
const AUTOMATION = `${AUTOMATIONS}/{automationId}`;
const READ_RIGHTS = "Needs the permission to manage the project.";

const automationEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: AUTOMATIONS,
    summary: "The rules of a project",
    description: `The oldest first. ${READ_RIGHTS}`,
    params: projectParamsSchema,
    query: automationListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(automationSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
  {
    method: "POST",
    path: AUTOMATIONS,
    right: "automate",
    summary: "Add a rule",
    description: [
      `When the trigger happens to a task of the project, the action is carried out, at most ${MAX_AUTOMATIONS} rules per project. ${RIGHTS} A trigger or action that cannot be used answers 400 with field trigger or action.`,
      `Triggers: ${TRIGGER_TYPES.join(", ")}. Creating a task is no change of its fields, and assigning an existing one to the project creates none.`,
      "A date is reached at the beginning of its day or at its time, in the time zone of the account of the rule, for open tasks, once per rule, task and day. Dates from before the rule was switched on are over.",
      "The rule acts for the account that created or changed it last, never with more rights than that one has at that moment. Without the permission to manage the project, or once what it names is out of reach, it pauses with pauseReason. A project in the trash or archived rests and goes on afterwards, without what came in between.",
      RULE_OUTLIVES,
      "Each occasion is carried out exactly once and listed in the runs. What a rule does sets off no rule, and an import sets off none.",
    ].join("\n\n"),
    params: projectParamsSchema,
    body: automationCreationSchema,
    responses: { 201: automationSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: AUTOMATION,
    summary: "A rule",
    description: READ_RIGHTS,
    params: automationParamsSchema,
    responses: { 200: automationSchema },
  },
  {
    method: "PATCH",
    path: AUTOMATION,
    right: "automate",
    summary: "Change a rule or switch it off and on",
    description: `${RIGHTS} From then on the rule acts for this account. What still waits is dropped. ${RULE_OUTLIVES} A trigger or action that cannot be used answers 400 with field trigger or action, also when the rule is switched on. A readOnly one answers 409 to a trigger or action.`,
    params: automationParamsSchema,
    body: automationChangeSchema,
    responses: { 200: automationSchema },
    errors: [409],
    versioned: true,
  },
  {
    method: "DELETE",
    path: AUTOMATION,
    right: "automate",
    summary: "Delete a rule with its log",
    description: `What still waits is dropped. ${RIGHTS} Needs the version in If-Match.`,
    params: automationParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: `${AUTOMATION}/runs`,
    summary: "The log of a rule",
    description: `One entry per occasion, the last first, for 30 days. ${READ_RIGHTS}`,
    params: automationParamsSchema,
    query: runListQuerySchema,
    responses: {
      200: z.object({
        data: z.array(runSchema.partial()),
        nextCursor: z.string().nullable(),
      }),
    },
  },
];

export const automatisierungEndpoints: Endpoint[] = [
  ...automationEndpoints,
  {
    method: "GET",
    path: WEBHOOKS,
    right: "automate",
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
    right: "automate",
    summary: "Add a webhook",
    description: [
      `Sends the chosen events of the project to the address, as JSON with POST. ${RIGHTS} At most ${MAX_WEBHOOKS} per project.`,
      WEBHOOK_OUTLIVES,
      "The body has version (1), id, type, timestamp and data with project, task, actor and, depending on the type, changes (field, oldValue, newValue as in the history of the task) or comment.",
      `A rule of the project whose action names the webhook sends ${AUTOMATION_EVENT}, whatever events are chosen here, with automation as { id }. The actor is the account of the rule then.`,
      ...WEBHOOK_SENDING,
    ].join("\n\n"),
    params: projectParamsSchema,
    body: webhookCreationSchema,
    responses: {
      201: webhookSchema.extend(webhookSecret),
    },
    errors: [409],
  },
  {
    method: "PATCH",
    path: WEBHOOK,
    right: "automate",
    summary: "Change, pause or resume a webhook",
    description: `${RIGHTS} From then on the webhook runs for this account, and within the restriction of the token that made the change. A pause drops what still waits, and so does the change of the account or to another token.`,
    params: webhookParamsSchema,
    body: webhookChangeSchema,
    responses: { 200: webhookSchema },
    versioned: true,
  },
  {
    method: "DELETE",
    path: WEBHOOK,
    right: "automate",
    summary: "Delete a webhook with its log",
    description: `${RIGHTS} Needs the version in If-Match.`,
    params: webhookParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "POST",
    path: `${WEBHOOK}/test`,
    right: "automate",
    summary: "Send a test message",
    description: `Of the type ${TEST_EVENT}, once, also while the webhook is paused. The answer is the entry in the log, which tells the result shortly afterwards. ${RIGHTS}`,
    params: webhookParamsSchema,
    responses: { 201: deliverySchema },
  },
  {
    method: "GET",
    path: `${WEBHOOK}/deliveries`,
    right: "automate",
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
