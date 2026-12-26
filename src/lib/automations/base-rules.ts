import {
  AUTOMATION_PAUSE_REASONS,
  CANCEL_REASONS,
  FAILURE_REASONS,
  type NOTHING_TO_DO,
} from "./rules";

/** What a rule of a base can be and what its log says. Without server code, forms use it too. */

/**
 * What sets a rule off, always for the entries of one table. Creating an entry is no change of its fields.
 * A day is reached at its beginning in the time zone of the base.
 */
export const BASE_TRIGGER_TYPES = [
  "entry.created",
  "entry.field_changed",
  "entry.choice_changed",
  "entry.date_reached",
  "entry.button_pressed",
] as const;

/** The others than eq are for numbers and days alone. */
export const TRIGGER_COMPARISONS = ["eq", "lt", "lte", "gt", "gte"] as const;
export type TriggerComparison = (typeof TRIGGER_COMPARISONS)[number];

/**
 * Without a value every change counts. With one only a change after which the field compares to it like
 * that and did not before, null with eq being one that empties the field. For several options or values
 * eq takes a single one of them, which has to be new. comparison is eq unless it is named.
 *
 * A formula sets a rule off when its result is kept in the entry and a change of the entry makes it another.
 */
export type BaseAutomationTrigger =
  | { type: "entry.created"; tableId: string }
  | {
      type: "entry.field_changed";
      tableId: string;
      fieldId: string;
      comparison?: TriggerComparison;
      value?: unknown;
    }
  /** Of a field with options. */
  | {
      type: "entry.choice_changed";
      tableId: string;
      fieldId: string;
      value?: unknown;
    }
  | { type: "entry.date_reached"; tableId: string; fieldId: string }
  /** Of a field of type button, by hand. At most one rule per button. */
  | { type: "entry.button_pressed"; tableId: string; fieldId: string };

export type BaseAutomationAction =
  /** A field of the entry, the value as in a change of it. */
  | { type: "set_field"; fieldId: string; value: unknown }
  /** The title may hold placeholders. */
  | { type: "create_task"; projectId: string; title: string }
  | { type: "notify"; accountId: string }
  /** Whoever is in this field of the entry then. */
  | { type: "notify"; fieldId: string }
  /** One of the base, whatever events and tables it is for. */
  | { type: "call_webhook"; webhookId: string };

/**
 * What a rule of a base can put into the title of a new task: the name of the entry that set it off, the names of
 * its table and base, and the day in the time zone of the base.
 */
export const BASE_PLACEHOLDERS = ["Name", "Tabelle", "Base", "Datum"] as const;

/** What becomes of a press, told to whoever pressed: nothing of what the rule does. */
export const BUTTON_RUN_REASONS = [
  "nothing_to_do",
  "entry_unavailable",
  "not_possible",
] as const;
export type ButtonRunReason = (typeof BUTTON_RUN_REASONS)[number];

/** base_restricted: the rule changes entries, which the account may not do in this base, see app.base_refusal. */
export const BASE_PAUSE_REASONS = [
  ...AUTOMATION_PAUSE_REASONS,
  "base_restricted",
] as const;
export type BasePauseReason = (typeof BASE_PAUSE_REASONS)[number];

/**
 * calculated: the day had come already when a formula was calculated anew without a change of the entry.
 * automation: a rule set the day, which sets off no other rule.
 */
export const BASE_CANCEL_REASONS = [...CANCEL_REASONS, "calculated"] as const;
export type BaseFailureReason =
  /** The base is locked against changes. */
  | "base_locked"
  | Exclude<(typeof FAILURE_REASONS)[number], "task_unavailable">
  /** It is in the trash, or gone for good. */
  | "entry_unavailable";
export const BASE_FAILURE_REASONS: readonly BaseFailureReason[] = [
  "entry_unavailable",
  "base_locked",
  ...FAILURE_REASONS.filter((reason) => reason !== "task_unavailable"),
];

export type BaseAutomationRunReason =
  | BasePauseReason
  | (typeof BASE_CANCEL_REASONS)[number]
  | BaseFailureReason
  | (typeof NOTHING_TO_DO)[number];
