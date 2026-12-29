import { readFieldValue } from "@/app/_ui/field-value";
import { EMPTIED } from "@/app/_ui/rules/when-value";
import {
  checkTitleTemplate,
  PLACEHOLDERS,
  type ActionType,
  type AutomationAction,
  type AutomationTrigger,
  type TriggerType,
} from "@/lib/automations/rules";
import type { PeopleScope } from "@/lib/people/rules";
import { TITLE_MAX_LENGTH } from "@/lib/tasks/rules";
import type { Named, RuleField } from "./sentence";

/** What the window of a rule holds, and what it stands for. Without server code. */

export { EMPTIED };
/** As a person: whoever is responsible for the task then. */
export const RESPONSIBLE = "__responsible__";

export type Draft = {
  on: TriggerType;
  /** The watched field, "" while none is chosen. */
  watched: string;
  /** By watched field: "" for every change, EMPTIED, or the value. */
  when: Record<string, string>;
  then: ActionType;
  /** The field to set, "" while none is chosen. */
  target: string;
  /** By field, so that each keeps its input. */
  values: Record<string, string[]>;
  projectId: string;
  title: string;
  accountId: string;
  webhookId: string;
};

/** What the window offers. */
export type RuleChoices = {
  fields: RuleField[];
  /** In which the person may create tasks. */
  projects: Named[];
  /** Whom the rules name, as far as they see the project. */
  people: Named[];
  peopleScope: PeopleScope;
  webhooks: Named[];
};

export type StoredRule = {
  trigger: AutomationTrigger;
  action:
    | Exclude<AutomationAction, { type: "create_task" | "call_webhook" }>
    | { type: "create_task"; projectId: string | null; title: string }
    | { type: "call_webhook"; webhookId: string | null };
};

export const offeredFields = (
  fields: RuleField[],
  use: "watched" | "settable",
) => fields.filter((field) => field[use] && !field.archived);

/** What the input of a value starts with: a field that cannot be empty has its first one. */
export function defaultTexts(field: RuleField): string[] {
  if (field.canEmpty) return [];
  if (field.type === "checkbox") return ["true"];
  const first = field.options.find(({ active }) => active !== false);
  return first ? [first.id] : [];
}

const texts = (value: unknown) =>
  value === null || value === undefined ? [] : [value].flat().map(String);

/** A new rule, or an existing one. What is hidden or gone has to be chosen anew. */
export function draftOf(
  choices: RuleChoices,
  projectId: string,
  rule?: StoredRule,
): Draft {
  const draft: Draft = {
    on: "task.status_changed",
    watched: "priority",
    when: {},
    then: "notify",
    target: "status",
    values: {},
    projectId: choices.projects.some(({ id }) => id === projectId)
      ? projectId
      : "",
    title: "",
    accountId: RESPONSIBLE,
    webhookId: choices.webhooks[0]?.id ?? "",
  };
  if (!rule) return draft;
  const known = (list: Named[], id: string | null) =>
    list.some((entry) => entry.id === id) ? id! : "";
  const field = (use: "watched" | "settable", id: string) =>
    offeredFields(choices.fields, use).some((entry) => entry.id === id)
      ? id
      : "";

  const { trigger, action } = rule;
  draft.on = trigger.type;
  if (
    trigger.type === "task.status_changed" ||
    trigger.type === "task.field_changed"
  ) {
    const watched =
      trigger.type === "task.status_changed" ? "status" : trigger.field;
    if (trigger.type === "task.field_changed") {
      draft.watched = field("watched", watched);
    }
    draft.when[watched] =
      trigger.value === undefined
        ? ""
        : trigger.value === null
          ? EMPTIED
          : String(trigger.value);
  }
  draft.then = action.type;
  switch (action.type) {
    case "set_field":
      draft.target = field("settable", action.field);
      draft.values[action.field] = texts(action.value);
      break;
    case "create_task":
      draft.projectId = known(choices.projects, action.projectId);
      draft.title = action.title;
      break;
    case "notify":
      draft.accountId =
        action.accountId === null
          ? RESPONSIBLE
          : known(choices.people, action.accountId);
      break;
    case "call_webhook":
      draft.webhookId = known(choices.webhooks, action.webhookId);
  }
  return draft;
}

function triggerOf(
  draft: Draft,
  fields: RuleField[],
): AutomationTrigger | string {
  const { on } = draft;
  if (on !== "task.status_changed" && on !== "task.field_changed") {
    return { type: on };
  }
  const id = on === "task.status_changed" ? "status" : draft.watched;
  const field = fields.find((entry) => entry.id === id);
  if (!field) return "Wähle das Feld des Auslösers.";
  const text = draft.when[id] ?? "";
  const value =
    text === ""
      ? undefined
      : text === EMPTIED
        ? null
        : field.type === "multi_select"
          ? text
          : readFieldValue(field.type!, [text]);
  const rest = value === undefined ? {} : { value };
  return on === "task.status_changed"
    ? { type: on, ...rest }
    : { type: on, field: id, ...rest };
}

function actionOf(
  draft: Draft,
  fields: RuleField[],
): AutomationAction | string {
  switch (draft.then) {
    case "set_field": {
      const field = fields.find((entry) => entry.id === draft.target);
      if (!field) return "Wähle das Feld, das gesetzt wird.";
      const value = readFieldValue(
        field.type!,
        draft.values[field.id] ?? defaultTexts(field),
      );
      return value === null && !field.canEmpty
        ? "Wähle einen Wert."
        : { type: "set_field", field: field.id, value };
    }
    case "create_task": {
      if (!draft.projectId) return "Wähle ein Projekt.";
      const checked = checkTitleTemplate(draft.title);
      return "title" in checked
        ? {
            type: "create_task",
            projectId: draft.projectId,
            title: checked.title,
          }
        : `Der Name braucht 1 bis ${TITLE_MAX_LENGTH} Zeichen. In geschweiften Klammern gibt es nur ${PLACEHOLDERS.map((name) => `{${name}}`).join(", ")}.`;
    }
    case "notify":
      return draft.accountId
        ? {
            type: "notify",
            accountId: draft.accountId === RESPONSIBLE ? null : draft.accountId,
          }
        : "Wähle eine Person.";
    case "call_webhook":
      return draft.webhookId
        ? { type: "call_webhook", webhookId: draft.webhookId }
        : "Wähle einen Webhook.";
  }
}

/** The rule the window describes, or what is missing. */
export function ruleOf(
  draft: Draft,
  fields: RuleField[],
): { trigger: AutomationTrigger; action: AutomationAction } | string {
  const trigger = triggerOf(draft, fields);
  if (typeof trigger === "string") return trigger;
  const action = actionOf(draft, fields);
  return typeof action === "string" ? action : { trigger, action };
}
