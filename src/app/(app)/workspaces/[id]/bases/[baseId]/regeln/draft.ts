import { readFieldValue } from "@/app/_ui/field-value";
import type { Named } from "@/app/_ui/rules/types";
import { EMPTIED } from "@/app/_ui/rules/when-value";
import type { BaseAutomation } from "@/lib/automations";
import {
  BASE_PLACEHOLDERS,
  type BaseAutomationAction,
  type BaseAutomationTrigger,
  type TriggerComparison,
} from "@/lib/automations/base-rules";
import { checkTitleTemplate, type ActionType } from "@/lib/automations/rules";
import type { PeopleScope } from "@/lib/people/rules";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
import type { RuleContext, RuleField, RuleTable } from "./sentence";

/** What the window of a rule of a base holds, and what it stands for. Without server code. */

export type BaseActionType = ActionType;
export type TriggerKind = BaseAutomationTrigger["type"];

/** "" for every change, EMPTIED, or a comparison with the value. */
export type Condition = {
  comparison: "" | typeof EMPTIED | TriggerComparison;
  value: string;
};

export type Draft = {
  tableId: string;
  on: TriggerKind;
  /** The field of the trigger, "" while none is chosen. */
  fieldId: string;
  /** By field. */
  when: Record<string, Condition>;
  then: BaseActionType;
  /** The field to set, "" while none is chosen. */
  target: string;
  /** By field, so that each keeps its input. */
  values: Record<string, string[]>;
  projectId: string;
  title: string;
  /** "account:<id>" or "field:<id>", "" while none is chosen. */
  recipient: string;
  webhookId: string;
};

/** What the window offers. `projects`: those in which the person may create tasks. */
export type RuleChoices = RuleContext & {
  /** From whom a person to notify is chosen. */
  peopleScope: PeopleScope;
  /** By button, the rule it has already. */
  taken: Record<string, string>;
};

export type StoredRule = {
  trigger: NonNullable<BaseAutomation["trigger"]>;
  action: NonNullable<BaseAutomation["action"]>;
};

export type DraftError = { part: "trigger" | "action"; message: string };

export const ANY: Condition = { comparison: "", value: "" };

export const tableOf = (
  choices: RuleChoices,
  id: string,
): RuleTable | undefined => choices.tables.find((table) => table.id === id);

/** The fields a part of the rule can name. */
export function offeredFields(
  choices: RuleChoices,
  tableId: string,
  use: "watched" | "choice" | "dated" | "button" | "settable" | "person",
  ruleId?: string,
): RuleField[] {
  return (tableOf(choices, tableId)?.fields ?? []).filter((field) => {
    if (use === "button") {
      const taken = choices.taken[field.id];
      return field.label !== null && (!taken || taken === ruleId);
    }
    if (use === "person") return field.isPerson;
    return use === "choice" ? field.choice && field.watched : field[use];
  });
}

export const comparisonsOf = (field: RuleField): TriggerComparison[] =>
  field.type === "number" || field.type === "date"
    ? ["eq", "lt", "lte", "gt", "gte"]
    : field.type
      ? ["eq"]
      : [];

/** What the input of a value starts with: a field that cannot be empty has its first one, but nobody by chance. */
export function defaultTexts(field: RuleField): string[] {
  if (field.canEmpty || field.people) return [];
  if (field.type === "checkbox") return ["true"];
  const first = field.options.find(({ active }) => active !== false);
  return first ? [first.id] : [];
}

const texts = (value: unknown) =>
  value === null || value === undefined ? [] : [value].flat().map(String);

const conditionOf = (
  value: unknown,
  comparison: TriggerComparison = "eq",
): Condition =>
  value === undefined
    ? ANY
    : value === null
      ? { comparison: EMPTIED, value: "" }
      : { comparison, value: String(value) };

/** A new rule, or an existing one. What is hidden or gone has to be chosen anew. */
export function draftOf(
  choices: RuleChoices,
  rule?: StoredRule & { id?: string },
  button?: { tableId: string; fieldId: string },
): Draft {
  const draft: Draft = {
    tableId: button?.tableId ?? choices.tables[0]?.id ?? "",
    on: button ? "entry.button_pressed" : "entry.created",
    fieldId: button?.fieldId ?? "",
    when: {},
    then: "set_field",
    target: "",
    values: {},
    projectId: "",
    title: "",
    recipient: "",
    webhookId: choices.webhooks[0]?.id ?? "",
  };
  if (!rule) return draft;
  const { trigger, action } = rule;
  draft.tableId = trigger.tableId;
  draft.on = trigger.type;
  const known = (list: Named[], id: string | null) =>
    list.some((entry) => entry.id === id) ? id! : "";
  if (trigger.type !== "entry.created") {
    const use =
      trigger.type === "entry.button_pressed"
        ? "button"
        : trigger.type === "entry.date_reached"
          ? "dated"
          : trigger.type === "entry.choice_changed"
            ? "choice"
            : "watched";
    draft.fieldId = known(
      offeredFields(choices, trigger.tableId, use, rule.id),
      trigger.fieldId,
    );
    if (
      trigger.type === "entry.field_changed" ||
      trigger.type === "entry.choice_changed"
    ) {
      draft.when[trigger.fieldId] = conditionOf(
        trigger.value,
        trigger.type === "entry.field_changed" ? trigger.comparison : "eq",
      );
    }
  }
  draft.then = action.type;
  switch (action.type) {
    case "set_field":
      draft.target = known(
        offeredFields(choices, trigger.tableId, "settable"),
        action.fieldId,
      );
      draft.values[action.fieldId] = texts(action.value);
      break;
    case "create_task":
      draft.projectId = known(choices.projects, action.projectId);
      draft.title = action.title;
      break;
    case "notify":
      draft.recipient =
        "fieldId" in action
          ? known(
              offeredFields(choices, trigger.tableId, "person"),
              action.fieldId,
            )
            ? `field:${action.fieldId}`
            : ""
          : known(choices.people, action.accountId)
            ? `account:${action.accountId}`
            : "";
      break;
    case "call_webhook":
      draft.webhookId = known(choices.webhooks, action.webhookId);
  }
  return draft;
}

const fault = (part: DraftError["part"], message: string) => ({
  part,
  message,
});

function triggerOf(
  draft: Draft,
  choices: RuleChoices,
  ruleId?: string,
): BaseAutomationTrigger | DraftError {
  const { on, tableId } = draft;
  if (!tableId) return fault("trigger", "Wähle eine Tabelle.");
  if (on === "entry.created") return { type: on, tableId };
  const use =
    on === "entry.button_pressed"
      ? "button"
      : on === "entry.date_reached"
        ? "dated"
        : on === "entry.choice_changed"
          ? "choice"
          : "watched";
  const field = offeredFields(choices, tableId, use, ruleId).find(
    ({ id }) => id === draft.fieldId,
  );
  if (!field) {
    return fault(
      "trigger",
      on === "entry.button_pressed"
        ? "Wähle einen Knopf."
        : "Wähle das Feld des Auslösers.",
    );
  }
  const base = { tableId, fieldId: field.id };
  if (on === "entry.button_pressed" || on === "entry.date_reached") {
    return { type: on, ...base };
  }
  const { comparison, value: text } = draft.when[field.id] ?? ANY;
  if (comparison === "") return { type: on, ...base };
  let value: unknown = null;
  if (comparison !== EMPTIED) {
    value =
      field.type === "multi_select"
        ? text || null
        : readFieldValue(field.type!, [text]);
    if (value === null) {
      return fault("trigger", "Gib den Wert der Bedingung ein.");
    }
  }
  return on === "entry.choice_changed"
    ? { type: on, ...base, value }
    : {
        type: on,
        ...base,
        comparison: comparison === EMPTIED ? "eq" : comparison,
        value,
      };
}

function actionOf(
  draft: Draft,
  choices: RuleChoices,
): BaseAutomationAction | DraftError {
  switch (draft.then) {
    case "set_field": {
      const field = offeredFields(choices, draft.tableId, "settable").find(
        ({ id }) => id === draft.target,
      );
      if (!field) return fault("action", "Wähle das Feld, das gesetzt wird.");
      const value = readFieldValue(
        field.type!,
        draft.values[field.id] ?? defaultTexts(field),
      );
      return value === null && !field.canEmpty
        ? fault("action", "Wähle einen Wert.")
        : { type: "set_field", fieldId: field.id, value };
    }
    case "create_task": {
      if (!draft.projectId) return fault("action", "Wähle ein Projekt.");
      const checked = checkTitleTemplate(draft.title, BASE_PLACEHOLDERS);
      return "title" in checked
        ? {
            type: "create_task",
            projectId: draft.projectId,
            title: checked.title,
          }
        : fault(
            "action",
            `Der Name braucht 1 bis ${TITLE_MAX_LENGTH} Zeichen. In geschweiften Klammern gibt es nur ${BASE_PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}.`,
          );
    }
    case "notify": {
      const [kind, id] = draft.recipient.split(":");
      if (!id) return fault("action", "Wähle eine Person.");
      return kind === "field"
        ? { type: "notify", fieldId: id }
        : { type: "notify", accountId: id };
    }
    case "call_webhook":
      return draft.webhookId
        ? { type: "call_webhook", webhookId: draft.webhookId }
        : fault("action", "Wähle einen Webhook.");
  }
}

/** The rule the window describes, or what is missing and where. */
export function ruleOf(
  draft: Draft,
  choices: RuleChoices,
  ruleId?: string,
):
  | { trigger: BaseAutomationTrigger; action: BaseAutomationAction }
  | DraftError {
  const trigger = triggerOf(draft, choices, ruleId);
  if ("part" in trigger) return trigger;
  const action = actionOf(draft, choices);
  return "part" in action ? action : { trigger, action };
}
