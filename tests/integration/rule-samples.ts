import {
  workflowOfRule,
  type AnyRule,
  type BaseRule,
  type ProjectRule,
} from "@/lib/automations/as-workflow";
import { TRIGGER_COMPARISONS } from "@/lib/automations/base-rules";
import { SETTABLE_FIELDS, TRIGGER_FIELDS } from "@/lib/automations/rules";

// A rule of every kind that there is, for what has to treat all of them alike. The first id stands for the table, the
// second one for a field.
export const SAMPLE_IDS = [
  "0b6f5c1e-1111-4222-8333-444455556666",
  "1c6f5c1e-1111-4222-8333-444455556666",
] as const;
const [A, B] = SAMPLE_IDS;

export const PROJECT_TRIGGERS: ProjectRule["trigger"][] = [
  { type: "task.created" },
  { type: "task.planned_reached" },
  { type: "task.deadline_reached" },
  { type: "task.status_changed" },
  { type: "task.status_changed", value: A },
  ...[...TRIGGER_FIELDS, `customFields.${A}`].flatMap((field) =>
    [{}, { value: null }, { value: A }, { value: false }].map((rest) => ({
      type: "task.field_changed" as const,
      field,
      ...rest,
    })),
  ),
];
export const PROJECT_ACTIONS: ProjectRule["action"][] = [
  ...[...SETTABLE_FIELDS, `customFields.${A}`].flatMap((field) =>
    [null, "{{trigger.task.title}}", 0, [], [A, B]].map((value) => ({
      type: "set_field" as const,
      field,
      value,
    })),
  ),
  ...[
    "Prüfen",
    "{Name} in {Projekt} am {Datum}, {Name}",
    "Klammer { allein",
    "{{Name}} und }{Name}{",
  ].map((title) => ({ type: "create_task" as const, projectId: A, title })),
  { type: "create_task", projectId: null, title: "{Name}" },
  { type: "notify", accountId: null },
  { type: "notify", accountId: A },
  { type: "call_webhook", webhookId: A },
  { type: "call_webhook", webhookId: null },
];
const at = { tableId: A, fieldId: B };
export const BASE_TRIGGERS: BaseRule["trigger"][] = [
  { type: "entry.created", tableId: A },
  { type: "entry.field_changed", ...at },
  { type: "entry.field_changed", ...at, comparison: "eq", value: null },
  ...TRIGGER_COMPARISONS.map((comparison) => ({
    type: "entry.field_changed" as const,
    ...at,
    comparison,
    value: 12,
  })),
  { type: "entry.choice_changed", ...at },
  { type: "entry.choice_changed", ...at, value: A },
  { type: "entry.date_reached", ...at },
  { type: "entry.button_pressed", ...at },
];
export const BASE_ACTIONS: BaseRule["action"][] = [
  ...[null, "{{trigger.entry.name}}", 12, true, [A]].map((value) => ({
    type: "set_field" as const,
    fieldId: B,
    value,
  })),
  {
    type: "create_task",
    projectId: A,
    title: "{Name} in {Tabelle}, {Base} am {Datum}",
  },
  { type: "create_task", projectId: null, title: "x" },
  { type: "notify", accountId: A },
  { type: "notify", fieldId: B },
  { type: "call_webhook", webhookId: A },
  { type: "call_webhook", webhookId: null },
];
export const PROJECT_RULES = PROJECT_TRIGGERS.flatMap((trigger) =>
  PROJECT_ACTIONS.map((action): ProjectRule => ({ trigger, action })),
);
export const BASE_RULES = BASE_TRIGGERS.flatMap((trigger) =>
  BASE_ACTIONS.map((action): BaseRule => ({ trigger, action })),
);

/** The columns and values of a rule that is published, for a test that adds one with SQL. */
export const RULE_COLUMNS = "published, published_number";
export const ruleValues = (rule: AnyRule) =>
  `'${JSON.stringify(workflowOfRule(rule)).replaceAll("'", "''")}', 1`;
