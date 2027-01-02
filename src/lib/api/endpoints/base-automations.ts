import { BASE_NOT_PROTECTED } from "./base-protection";
import { z } from "zod";
import {
  BASE_CANCEL_REASONS,
  BASE_FAILURE_REASONS,
  BASE_PAUSE_REASONS,
  BASE_PLACEHOLDERS,
  BASE_TRIGGER_TYPES,
  TRIGGER_COMPARISONS,
} from "@/lib/automations/base-rules";
import { MAX_AUTOMATIONS, NOTHING_TO_DO } from "@/lib/automations/rules";
import { AUTOMATION_EVENT } from "@/lib/webhooks/rules";
import { versionField, type Endpoint } from "../contract";
import { listQuery } from "../query";
import {
  AUTOMATION_CORE_FIELDS,
  automationSchema,
  RUNNING_PART,
  RULE_OUTLIVES,
  RUN_CORE_FIELDS,
  runSchema,
} from "./automatisierung";
import { baseParamsSchema } from "./zugriff";

const tableId = z.uuid();
const value = z.unknown().optional();
const trigger = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("entry.created"), tableId }),
  z.strictObject({
    type: z.literal("entry.field_changed"),
    tableId,
    fieldId: z.uuid().meta({
      description:
        "Any field whose value is in the entry itself: none that the entry fills, no lookup, and only a formula with kept results.",
    }),
    comparison: z.enum(TRIGGER_COMPARISONS).optional().meta({
      description:
        "How the new value has to be to value, eq without it. The others are for numbers and days alone.",
    }),
    value: value.meta({
      description:
        "Only a change counts after which the field is like that and was not before. An empty field never is, null with eq is a change that empties it. Without a value every change counts. For several options a single one of them, which has to be new. Not for links and files.",
    }),
  }),
  z.strictObject({
    type: z.literal("entry.choice_changed"),
    tableId,
    fieldId: z.uuid().meta({ description: "A field with options." }),
    value: value.meta({
      description: "The id of an option, null for none. Without it any change.",
    }),
  }),
  z.strictObject({
    type: z.literal("entry.button_pressed"),
    tableId,
    fieldId: z.uuid().meta({
      description: "A field of type button, which has at most one rule.",
    }),
  }),
  z.strictObject({
    type: z.literal("entry.date_reached"),
    tableId,
    fieldId: z.uuid().meta({
      description: "A field with a day, or a formula with kept days.",
    }),
  }),
]);

const setField = z.strictObject({
  type: z.literal("set_field"),
  fieldId: z.uuid().meta({
    description:
      "A field of the table of the trigger, except links, files, buttons and all that is computed.",
  }),
  value: z
    .unknown()
    .meta({ description: "As in a change of the entry, null empties it." }),
});
const newTask = {
  type: z.literal("create_task"),
  title: z.string().meta({
    description: `May hold ${BASE_PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}: the name of the entry that set the rule off, those of its table and base, and the day.`,
  }),
};
const notify = [
  z.strictObject({ type: z.literal("notify"), accountId: z.uuid() }),
  z.strictObject({
    type: z.literal("notify"),
    fieldId: z.uuid().meta({
      description:
        "A field with a person of the table: whoever is in it then hears of it.",
    }),
  }),
] as const;
const webhookCall = { type: z.literal("call_webhook") };
const action = z.union([
  setField,
  z.strictObject({ ...newTask, projectId: z.uuid() }),
  ...notify,
  z.strictObject({
    ...webhookCall,
    webhookId: z.uuid().meta({
      description: `A webhook of the base. It sends ${AUTOMATION_EVENT}, whatever events and tables it is for.`,
    }),
  }),
]);
const hidden = "Null when this account does not see it.";

const ruleSchema = automationSchema
  .omit({ projectId: true, trigger: true, action: true, pauseReason: true })
  .extend({
    baseId: z.uuid(),
    trigger: trigger.nullable().meta({ description: RUNNING_PART }),
    action: z
      .union([
        setField,
        z.strictObject({
          ...newTask,
          projectId: z.uuid().nullable().meta({ description: hidden }),
        }),
        ...notify,
        z.strictObject({
          ...webhookCall,
          webhookId: z.uuid().nullable().meta({ description: hidden }),
        }),
      ])
      .nullable()
      .meta({ description: RUNNING_PART }),
    pauseReason: z.enum(BASE_PAUSE_REASONS).nullable().meta({
      description:
        "manual: by a manager, also once one changes a halted rule without switching it on. access_lost: the account may not manage the base any more. field_unavailable: a field that the rule names is deleted or cannot be used like this any more. project_unavailable: the project for the new task is gone, archived or out of reach of the account. webhook_unavailable: the webhook is deleted. base_restricted: the rule changes entries, and its account is not on the list of those who may change the base. Null while active.",
    }),
  });

const baseRunSchema = runSchema.omit({ reason: true, object: true }).extend({
  pressedBy: z
    .object({ id: z.uuid(), name: z.string() })
    .nullable()
    .meta({ description: "Who pressed the button, null for other triggers." }),
  pressedByToken: z
    .string()
    .nullable()
    .meta({ description: "The name of the agent that pressed, null without." }),
  reason: z
    .enum([
      ...BASE_PAUSE_REASONS,
      ...BASE_CANCEL_REASONS,
      ...BASE_FAILURE_REASONS,
      ...NOTHING_TO_DO,
    ])
    .nullable()
    .meta({
      description: [
        `canceled: the pause reason, or ${BASE_CANCEL_REASONS.join(", ")}. import: the day had come already when an import brought it. automation: another rule set the day. calculated: a formula was calculated anew without a change of the entry and gave a day that had come. at_rest: the base or the table was in the trash, or the base archived.`,
        "failed: base_locked, entry_unavailable (in the trash or gone), not_editable, missing_fields (required fields of the task), value_unavailable, recipient_unavailable, webhook_paused, or error (tried again up to five times first).",
        "done without effect: unchanged (the field had the value), no_recipient (nobody is in the field). Null otherwise.",
      ].join(" "),
    }),
  object: z
    .object({
      type: z.literal("base_entry"),
      id: z.uuid(),
      tableId: z.uuid(),
      title: z.string().meta({ description: "Empty without a name." }),
    })
    .nullable()
    .meta({
      description:
        "What set the rule off, null once this account does not see it.",
    }),
});

export const baseAutomationListQuerySchema = listQuery(
  Object.keys(ruleSchema.shape),
  AUTOMATION_CORE_FIELDS,
);
export const baseRunListQuerySchema = listQuery(
  Object.keys(baseRunSchema.shape),
  RUN_CORE_FIELDS,
);
export const baseAutomationParamsSchema = baseParamsSchema.extend({
  automationId: z.uuid(),
});
export const baseAutomationCreationSchema = z.strictObject({ trigger, action });
export const baseAutomationChangeSchema = z
  .strictObject({
    version: versionField,
    trigger: trigger.optional(),
    action: action.optional(),
    active: z.boolean().optional().meta({
      description: "false switches the rule off, true on.",
    }),
  })
  .refine(
    ({ trigger, action, active }) =>
      (trigger ?? action ?? active) !== undefined,
    "Send at least one change besides 'version'.",
  );

const AUTOMATIONS = "/api/v1/bases/{baseId}/automations";
const AUTOMATION = `${AUTOMATIONS}/{automationId}`;
const RIGHTS = `Needs the permission to manage the base, and of a token the level manage for bases. ${BASE_NOT_PROTECTED}`;
const READ_RIGHTS = "Needs the permission to manage the base.";
const nextCursor = z.string().nullable();

export const baseAutomationEndpoints: Endpoint[] = [
  {
    method: "GET",
    path: AUTOMATIONS,
    summary: "The rules of a base",
    description: `Of all its tables, the oldest first. ${READ_RIGHTS}`,
    params: baseParamsSchema,
    query: baseAutomationListQuerySchema,
    responses: {
      200: z.object({ data: z.array(ruleSchema.partial()), nextCursor }),
    },
  },
  {
    method: "POST",
    path: AUTOMATIONS,
    right: "automate",
    summary: "Add a rule to a base",
    description: [
      `When the trigger happens to an entry of the table, the action is carried out, at most ${MAX_AUTOMATIONS} rules per base. ${RIGHTS} A trigger or action that cannot be used answers 400 with field trigger or action.`,
      `Triggers: ${BASE_TRIGGER_TYPES.join(", ")}. Creating an entry is no change of its fields. A formula counts when a change of its entry gives it another result, not when it is written or calculated anew itself.`,
      "A button is pressed with POST on an entry, see there. A press that stands for the same rule and entry as one that waits or one of the last five seconds is that one.",
      "A day is reached at its beginning in the time zone of the base, once per rule, entry and day. Days from before the rule was switched on are over.",
      "The rule acts for the account that created or changed it last, never with more rights than that one has at that moment. Without the permission to manage the base, or once what it names is out of reach, it pauses with pauseReason. While the base is archived or the base or the table is in the trash it rests and goes on afterwards, without what came in between.",
      RULE_OUTLIVES,
      "Each occasion is carried out exactly once and listed in the runs. What a rule does sets off no rule, and an import sets off none.",
    ].join("\n\n"),
    params: baseParamsSchema,
    body: baseAutomationCreationSchema,
    responses: { 201: ruleSchema },
    errors: [409],
  },
  {
    method: "GET",
    path: AUTOMATION,
    summary: "A rule of a base",
    description: READ_RIGHTS,
    params: baseAutomationParamsSchema,
    responses: { 200: ruleSchema },
  },
  {
    method: "PATCH",
    path: AUTOMATION,
    right: "automate",
    summary: "Change a rule of a base or switch it off and on",
    description: `${RIGHTS} From then on the rule acts for this account. What still waits is dropped. ${RULE_OUTLIVES} A trigger or action that cannot be used answers 400 with field trigger or action, also when the rule is switched on. A readOnly one answers 409 to a trigger or action.`,
    params: baseAutomationParamsSchema,
    body: baseAutomationChangeSchema,
    responses: { 200: ruleSchema },
    errors: [409],
    versioned: true,
  },
  {
    method: "DELETE",
    path: AUTOMATION,
    right: "automate",
    summary: "Delete a rule of a base with its log",
    description: `What still waits is dropped. ${RIGHTS} Needs the version in If-Match.`,
    params: baseAutomationParamsSchema,
    responses: { 204: null },
    versioned: true,
  },
  {
    method: "GET",
    path: `${AUTOMATION}/runs`,
    summary: "The log of a rule of a base",
    description: `One entry per occasion, the last first, for 30 days. ${READ_RIGHTS}`,
    params: baseAutomationParamsSchema,
    query: baseRunListQuerySchema,
    responses: {
      200: z.object({ data: z.array(baseRunSchema.partial()), nextCursor }),
    },
  },
];
