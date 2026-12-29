import {
  PRIORITIES,
  TITLE_MAX_LENGTH,
  normalizeTitle,
} from "@/lib/tasks/rules";

/** What a rule of a project can be and what its log says. Without server code, forms use it too. */

/**
 * What sets a rule off. Creating a task is no change of its fields, and assigning an existing one to the
 * project creates none. A date is reached at the beginning of its day or at its time, for tasks that are
 * open, in the time zone of the account the rule acts for.
 */
export const TRIGGER_TYPES = [
  "task.created",
  "task.status_changed",
  "task.field_changed",
  "task.planned_reached",
  "task.deadline_reached",
] as const;
export type TriggerType = (typeof TRIGGER_TYPES)[number];

/**
 * The fields of a task whose change sets a rule off, besides customFields.<field id>. The names are
 * those of the history. The description is not among them: a later job tells of its changes.
 */
export const TRIGGER_FIELDS = [
  "title",
  "type",
  "priority",
  "milestone",
  "labels",
  "assignee",
  "agent",
  "planned",
  "deadline",
] as const;
type TriggerField = (typeof TRIGGER_FIELDS)[number];

/**
 * The fields a rule can set, besides customFields.<field id>. No dates: reaching the one that a rule
 * set would set off the next rule.
 */
export const SETTABLE_FIELDS = [
  "status",
  "type",
  "priority",
  "milestone",
  "labels",
  "assignee",
] as const;
type SettableField = (typeof SETTABLE_FIELDS)[number];

/**
 * Without a value every change counts, with null only one that empties the field. For labels and
 * several options the value is a single one of them, which has to be new.
 */
export type AutomationTrigger =
  | {
      type: "task.created" | "task.planned_reached" | "task.deadline_reached";
    }
  | { type: "task.status_changed"; value?: unknown }
  | { type: "task.field_changed"; field: string; value?: unknown };

export const ACTION_TYPES = [
  "set_field",
  "create_task",
  "notify",
  "call_webhook",
] as const;
export type ActionType = (typeof ACTION_TYPES)[number];

export type AutomationAction =
  /** The value as in a change of the task, labels replace those of the task. */
  | { type: "set_field"; field: string; value: unknown }
  /** The title may hold placeholders. */
  | { type: "create_task"; projectId: string; title: string }
  /** Null for whoever is responsible for the task then. */
  | { type: "notify"; accountId: string | null }
  | { type: "call_webhook"; webhookId: string };

/** Per project or base, because every change asks for them. */
export const MAX_AUTOMATIONS = 50;

/**
 * manual: by a manager. access_lost: the account the rule acts for may not manage the project any
 * more. The others: what the rule names is gone, archived or out of reach of that account.
 */
export const AUTOMATION_PAUSE_REASONS = [
  "manual",
  "access_lost",
  "field_unavailable",
  "project_unavailable",
  "webhook_unavailable",
] as const;
export type AutomationPauseReason = (typeof AUTOMATION_PAUSE_REASONS)[number];

export const AUTOMATION_RUN_STATUSES = [
  "waiting",
  "done",
  "failed",
  "canceled",
] as const;
export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

/**
 * Why a run was canceled, besides the reasons for a pause. import and automation: the date had come
 * already when an import brought it or another rule opened the task again.
 */
export const CANCEL_REASONS = [
  "paused",
  "changed",
  "at_rest",
  "import",
  "automation",
] as const;

/**
 * Why a run failed. Apart from error, which stands for several unexpected ones, it is not tried again.
 * task_unavailable: the task is in the trash, has left the project or is out of reach of the account.
 * not_editable: the account may not edit the task. missing_fields: it cannot be done without required
 * fields. value_unavailable: the value cannot be chosen any more. recipient_unavailable: the person does
 * not see the project any more. webhook_paused: the webhook is paused or cannot send.
 */
export const FAILURE_REASONS = [
  "task_unavailable",
  "not_editable",
  "missing_fields",
  "value_unavailable",
  "recipient_unavailable",
  "webhook_paused",
  "error",
] as const;
export type FailureReason = (typeof FAILURE_REASONS)[number];

/** Why there was nothing to do. unchanged: the field had the value. no_recipient: nobody is responsible. */
export const NOTHING_TO_DO = ["unchanged", "no_recipient"] as const;

export type AutomationRunReason =
  | AutomationPauseReason
  | (typeof CANCEL_REASONS)[number]
  | FailureReason
  | (typeof NOTHING_TO_DO)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (raw: unknown): raw is string =>
  typeof raw === "string" && UUID.test(raw);

const CUSTOM = "customFields.";
/** The id in customFields.<field id>, null for any other name. */
export function customFieldId(field: string): string | null {
  const id = field.slice(CUSTOM.length);
  return field.startsWith(CUSTOM) && isId(id) ? id.toLowerCase() : null;
}

export const isTriggerField = (field: string): field is TriggerField =>
  (TRIGGER_FIELDS as readonly string[]).includes(field);
export const isSettableField = (field: string): field is SettableField =>
  (SETTABLE_FIELDS as readonly string[]).includes(field);

/** The value in its normal form when it has the form of one of the field, undefined otherwise. */
export function readFieldValue(field: SettableField, raw: unknown): unknown {
  switch (field) {
    case "status":
      return isId(raw) ? raw.toLowerCase() : undefined;
    case "type":
    case "assignee":
      if (raw === null) return null;
      return isId(raw) ? raw.toLowerCase() : undefined;
    case "priority":
      return PRIORITIES.find((priority) => priority === raw);
    case "milestone":
      return typeof raw === "boolean" ? raw : undefined;
    case "labels":
      return Array.isArray(raw) && raw.every(isId)
        ? [...new Set(raw.map((id) => id.toLowerCase()))]
        : undefined;
  }
}

/**
 * What a rule can put into the title of a new task: the title of the task that set it off, the name of the
 * project of the rule, and the day in the time zone of the account the rule acts for.
 */
export const PLACEHOLDERS = ["Name", "Projekt", "Datum"] as const;

/** The title in its normal form, or why it is none. */
export function checkTitleTemplate(
  raw: string,
  placeholders: readonly string[] = PLACEHOLDERS,
): { title: string } | { message: string } {
  const title = normalizeTitle(raw);
  if (title === null) {
    return {
      message: `The title is empty or longer than ${TITLE_MAX_LENGTH} characters.`,
    };
  }
  const known = placeholders.map((name) => `{${name}}`);
  const unknown = title
    .match(/\{[^{}]*\}/g)
    ?.find((placeholder) => !known.includes(placeholder));
  return unknown === undefined
    ? { title }
    : {
        message: `Unknown placeholder ${unknown.slice(0, 50)}. There are ${known.join(", ")}.`,
      };
}

/** The title of a new task. What is put in is never read for placeholders, and the end is cut off if need be. */
export function fillTitle(
  template: string,
  values: Record<string, string>,
): string {
  return template
    .replace(
      new RegExp(`\\{(${Object.keys(values).join("|")})\\}`, "g"),
      (_, name: string) => values[name]!,
    )
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, TITLE_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/, "")
    .trimEnd();
}
