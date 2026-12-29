import { formatFieldValue } from "@/app/_ui/field-value";
import type { Named } from "@/app/_ui/rules/types";
import {
  SETTABLE_FIELDS,
  TRIGGER_FIELDS,
  type AutomationAction,
  type AutomationPauseReason,
  type AutomationRunReason,
  type AutomationRunStatus,
  type AutomationTrigger,
} from "@/lib/automations/rules";
import type { FieldType, FieldValue } from "@/lib/fields/value";
import type { PeopleAt, PeopleScope } from "@/lib/people/rules";
import { PRIORITY_CHOICES } from "../../aufgaben/values";

/** The parts of a rule in words. Without server code. */

export type { Named };

/** A field a rule can watch or set, by the name it has in a rule. */
export type RuleField = {
  id: string;
  name: string;
  /** Null: a rule can only tell that it changed, not to what. */
  type: FieldType | null;
  options: Named[];
  /** From whom a person is chosen. The options are then only those whose names are known. */
  people?: PeopleScope;
  /** Has a state without a value. */
  canEmpty: boolean;
  watched: boolean;
  settable: boolean;
  /** Still known by name, but not offered any more. */
  archived?: boolean;
};

export type RuleContext = {
  fields: RuleField[];
  projects: Named[];
  people: Named[];
  webhooks: Named[];
};

export function ruleFields(input: {
  statuses: Named[];
  types: Named[];
  labels: Named[];
  /** Those whose names are known. */
  people: Named[];
  peopleAt: PeopleAt;
  custom: {
    fieldId: string;
    name: string;
    type: FieldType;
    archived: boolean;
    options: Named[];
  }[];
}): RuleField[] {
  const fixed = (
    id: string,
    name: string,
    type: FieldType | null,
    options: Named[] = [],
    canEmpty = false,
  ): RuleField => ({
    id,
    name,
    type,
    options,
    canEmpty,
    watched: (TRIGGER_FIELDS as readonly string[]).includes(id),
    settable: (SETTABLE_FIELDS as readonly string[]).includes(id),
  });
  return [
    fixed("status", "Status", "single_select", input.statuses),
    fixed("title", "Titel", null),
    fixed("type", "Typ", "single_select", input.types, true),
    fixed("priority", "Priorität", "single_select", PRIORITY_CHOICES),
    fixed("milestone", "Meilenstein", "checkbox"),
    fixed("labels", "Etiketten", "multi_select", input.labels, true),
    {
      ...fixed("assignee", "Zuständig", "person", input.people, true),
      people: { kind: "assignees", at: input.peopleAt },
    },
    fixed("agent", "Agent", null, [], true),
    fixed("planned", "Termin", null, [], true),
    fixed("deadline", "Deadline", null, [], true),
    ...input.custom.map((field) => ({
      id: `customFields.${field.fieldId}`,
      name: field.name,
      type: field.type,
      options: field.type === "person" ? input.people : field.options,
      ...(field.type === "person" && {
        people: { kind: "viewers" as const, at: input.peopleAt },
      }),
      canEmpty: true,
      watched: true,
      settable: true,
      archived: field.archived,
    })),
  ];
}

const nameOf = (list: Named[], id: string) =>
  list.find((entry) => entry.id === id)?.name;

function valueText(field: RuleField | undefined, value: unknown): string {
  // Of a field that is gone, nothing tells what its values mean.
  if (!field?.type) return "Unbekannt";
  return (
    formatFieldValue(field.type, value as FieldValue, field.options) ??
    "Kein Wert"
  );
}

const fieldName = (field: RuleField | undefined) =>
  field?.name ?? "Gelöschtes Feld";

export function triggerText(
  trigger: AutomationTrigger,
  { fields }: RuleContext,
): string {
  switch (trigger.type) {
    case "task.created":
      return "Aufgabe angelegt";
    case "task.planned_reached":
      return "Termin erreicht";
    case "task.deadline_reached":
      return "Deadline erreicht";
    case "task.status_changed": {
      const status = fields.find(({ id }) => id === "status");
      return trigger.value === undefined
        ? "Status geändert"
        : `Status wird „${valueText(status, trigger.value)}“`;
    }
    case "task.field_changed": {
      const field = fields.find(({ id }) => id === trigger.field);
      const name = fieldName(field);
      if (trigger.value === undefined) return `${name} geändert`;
      if (trigger.value === null) return `${name} geleert`;
      // Of several values the rule waits for a single new one.
      const several = field?.type === "multi_select";
      const value = valueText(
        field,
        several ? [trigger.value as string] : trigger.value,
      );
      return `${name} ${several ? "bekommt" : "wird"} „${value}“`;
    }
  }
}

export function actionText(
  action:
    | Exclude<AutomationAction, { type: "create_task" | "call_webhook" }>
    | { type: "create_task"; projectId: string | null; title: string }
    | { type: "call_webhook"; webhookId: string | null },
  { fields, projects, people, webhooks }: RuleContext,
): string {
  switch (action.type) {
    case "set_field": {
      const field = fields.find(({ id }) => id === action.field);
      const { value } = action;
      return value === null || (Array.isArray(value) && value.length === 0)
        ? `${fieldName(field)} leeren`
        : `${fieldName(field)} auf „${valueText(field, value)}“ setzen`;
    }
    case "create_task": {
      const project = action.projectId && nameOf(projects, action.projectId);
      return project
        ? `Aufgabe „${action.title}“ in ${project} anlegen`
        : `Aufgabe „${action.title}“ in einem Projekt anlegen, das du nicht siehst`;
    }
    case "notify":
      return action.accountId === null
        ? "Zuständige Person benachrichtigen"
        : `${nameOf(people, action.accountId) ?? "Eine Person ohne Zugriff auf das Projekt"} benachrichtigen`;
    case "call_webhook": {
      const url = action.webhookId && nameOf(webhooks, action.webhookId);
      return url
        ? `Webhook „${url}“ auslösen`
        : "Einen Webhook auslösen, den du nicht siehst";
    }
  }
}

/** Why a rule was halted, null for one that somebody switched off. */
export function pauseText(
  reason: AutomationPauseReason,
  account: string,
): string | null {
  return {
    manual: null,
    access_lost: `${account} verwaltet dieses Projekt nicht mehr`,
    field_unavailable: "Ein Feld, das die Regel nennt, gibt es nicht mehr",
    project_unavailable:
      "Im Projekt für die neue Aufgabe kann nichts mehr angelegt werden",
    webhook_unavailable: "Den Webhook gibt es nicht mehr",
  }[reason];
}

const REASONS: Record<AutomationRunReason, string> = {
  manual: "Die Regel war ausgeschaltet.",
  access_lost: "Das Konto der Regel durfte das Projekt nicht mehr verwalten.",
  field_unavailable: "Ein Feld der Regel gab es nicht mehr.",
  project_unavailable:
    "Im Projekt für die neue Aufgabe konnte nichts angelegt werden.",
  webhook_unavailable: "Den Webhook gab es nicht mehr.",
  paused: "Die Regel wurde ausgeschaltet.",
  changed: "Die Regel wurde geändert.",
  at_rest: "Das Projekt war archiviert oder im Papierkorb.",
  import: "Der Termin war beim Import schon erreicht.",
  automation: "Eine Regel hat die Aufgabe wieder geöffnet.",
  task_unavailable: "Die Aufgabe war nicht mehr erreichbar.",
  not_editable: "Die Aufgabe durfte nicht bearbeitet werden.",
  missing_fields: "Der Aufgabe fehlen Pflichtfelder.",
  value_unavailable: "Der Wert steht nicht mehr zur Wahl.",
  recipient_unavailable: "Die Person sieht das Projekt nicht mehr.",
  webhook_paused: "Der Webhook war pausiert oder konnte nicht senden.",
  error: "Ein unerwarteter Fehler ist aufgetreten.",
  unchanged: "Das Feld hatte den Wert schon.",
  no_recipient: "Niemand war zuständig.",
};

export function runText({
  status,
  reason,
}: {
  status: AutomationRunStatus;
  reason: AutomationRunReason | null;
}): { result: string; reason: string | null } {
  const idle = reason === "unchanged" || reason === "no_recipient";
  return {
    result: {
      waiting: reason ? "Wird wiederholt" : "Wartet",
      done: idle ? "Nichts zu tun" : "Ausgeführt",
      failed: "Fehlgeschlagen",
      canceled: "Verworfen",
    }[status],
    reason: reason && REASONS[reason],
  };
}
