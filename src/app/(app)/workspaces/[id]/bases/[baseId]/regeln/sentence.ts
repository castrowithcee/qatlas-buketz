import { formatFieldValue } from "@/app/_ui/field-value";
import type { Named } from "@/app/_ui/rules/types";
import type { BaseAutomation } from "@/lib/automations";
import type {
  BaseAutomationRunReason,
  BaseAutomationTrigger,
  BasePauseReason,
  TriggerComparison,
} from "@/lib/automations/base-rules";
import type { AutomationRunStatus } from "@/lib/automations/rules";
import type { BaseFieldType, FieldType, FieldValue } from "@/lib/fields/value";
import type { PeopleScope } from "@/lib/people/rules";

/** The parts of a rule of a base in words. Without server code. */

/** A field as a rule sees it. */
export type RuleField = {
  id: string;
  name: string;
  /** What its values are, of a formula its results. Null: a rule can only tell that it changed. */
  type: BaseFieldType | null;
  options: Named[];
  /** From whom a person is chosen. The options are then only those whose names are known. */
  people?: PeopleScope;
  /** Has a state without a value. */
  canEmpty: boolean;
  watched: boolean;
  /** Has options, so that a change of the choice is a trigger. */
  choice: boolean;
  /** Holds a day, so that reaching it is a trigger. */
  dated: boolean;
  settable: boolean;
  isPerson: boolean;
  /** Of a button, null for every other field. */
  label: string | null;
};

export type RuleTable = { id: string; name: string; fields: RuleField[] };

export type RuleContext = {
  tables: RuleTable[];
  projects: Named[];
  /** Whom the rules name, as far as they see the base. */
  people: Named[];
  webhooks: Named[];
};

export const COMPARISON_LABELS: Record<TriggerComparison, string> = {
  eq: "ist",
  lt: "unter",
  lte: "höchstens",
  gt: "über",
  gte: "mindestens",
};
/** The same of days. */
export const DAY_LABELS: Record<TriggerComparison, string> = {
  eq: "ist",
  lt: "vor",
  lte: "bis",
  gt: "nach",
  gte: "ab",
};

const nameOf = (list: Named[], id: string) =>
  list.find((entry) => entry.id === id)?.name;

export function valueText(
  field: RuleField | undefined,
  value: unknown,
): string {
  // Of a field that is gone, nothing tells what its values mean.
  if (!field?.type) return "Unbekannt";
  if (value === null || value === undefined) return "Kein Wert";
  return (
    formatFieldValue(
      field.type as FieldType,
      value as FieldValue,
      field.options,
    ) ?? String(value)
  );
}

const fieldName = (field: RuleField | undefined) =>
  field?.name ?? "Gelöschtes Feld";

const findField = ({ tables }: RuleContext, tableId: string, id: string) =>
  tables
    .find((table) => table.id === tableId)
    ?.fields.find((field) => field.id === id);

function changedText(
  field: RuleField | undefined,
  comparison: TriggerComparison,
  value: unknown,
): string {
  const name = fieldName(field);
  if (value === undefined) return `${name} geändert`;
  if (value === null) return `${name} geleert`;
  const several = field?.type === "multi_select";
  const text = valueText(field, several ? [value] : value);
  if (comparison === "eq") {
    return `${name} ${several ? "bekommt" : "wird"} „${text}“`;
  }
  if (field?.type === "date") {
    return `${name} wird ${DAY_LABELS[comparison]} ${text} gesetzt`;
  }
  const words = {
    lt: "sinkt unter",
    lte: "sinkt auf höchstens",
    gt: "steigt über",
    gte: "steigt auf mindestens",
  };
  return `${name} ${words[comparison]} ${text}`;
}

export function triggerText(
  trigger: BaseAutomationTrigger,
  context: RuleContext,
): string {
  if (trigger.type === "entry.created") return "Neuer Eintrag";
  const field = findField(context, trigger.tableId, trigger.fieldId);
  switch (trigger.type) {
    case "entry.button_pressed":
      return `Knopf „${field?.label ?? fieldName(field)}“ gedrückt`;
    case "entry.date_reached":
      return `${fieldName(field)} erreicht`;
    case "entry.choice_changed": {
      const { value } = trigger;
      if (value === undefined) return `${fieldName(field)} wechselt`;
      if (value === null) return `${fieldName(field)} wird geleert`;
      return `${fieldName(field)} wechselt zu „${valueText(
        field,
        field?.type === "multi_select" ? [value] : value,
      )}“`;
    }
    case "entry.field_changed":
      return changedText(field, trigger.comparison ?? "eq", trigger.value);
  }
}

export function actionText(
  action: NonNullable<BaseAutomation["action"]>,
  tableId: string,
  context: RuleContext,
): string {
  switch (action.type) {
    case "set_field": {
      const field = findField(context, tableId, action.fieldId);
      const { value } = action;
      return value === null || (Array.isArray(value) && value.length === 0)
        ? `${fieldName(field)} leeren`
        : `${fieldName(field)} auf „${valueText(field, value)}“ setzen`;
    }
    case "create_task": {
      const project =
        action.projectId && nameOf(context.projects, action.projectId);
      return project
        ? `Aufgabe „${action.title}“ in ${project} anlegen`
        : `Aufgabe „${action.title}“ in einem Projekt anlegen, das du nicht siehst`;
    }
    case "notify":
      return "fieldId" in action
        ? `Person aus „${fieldName(findField(context, tableId, action.fieldId))}“ benachrichtigen`
        : `${nameOf(context.people, action.accountId) ?? "Eine Person ohne Zugriff auf die Base"} benachrichtigen`;
    case "call_webhook": {
      const url =
        action.webhookId && nameOf(context.webhooks, action.webhookId);
      return url
        ? `Webhook „${url}“ auslösen`
        : "Einen Webhook auslösen, den du nicht siehst";
    }
  }
}

/** Why a rule was halted, null for one that somebody switched off. */
export function pauseText(
  reason: BasePauseReason,
  account: string,
): string | null {
  return {
    manual: null,
    access_lost: `${account} verwaltet diese Base nicht mehr`,
    base_restricted: `${account} darf diese Base nicht mehr bearbeiten`,
    field_unavailable: "Ein Feld, das die Regel nennt, gibt es nicht mehr",
    project_unavailable:
      "Im Projekt für die neue Aufgabe kann nichts mehr angelegt werden",
    webhook_unavailable: "Den Webhook gibt es nicht mehr",
  }[reason];
}

const REASONS: Record<BaseAutomationRunReason, string> = {
  manual: "Die Regel war ausgeschaltet.",
  access_lost: "Das Konto der Regel durfte die Base nicht mehr verwalten.",
  base_restricted: "Das Konto der Regel durfte die Base nicht mehr bearbeiten.",
  field_unavailable: "Ein Feld der Regel gab es nicht mehr.",
  project_unavailable:
    "Im Projekt für die neue Aufgabe konnte nichts angelegt werden.",
  webhook_unavailable: "Den Webhook gab es nicht mehr.",
  paused: "Die Regel wurde ausgeschaltet.",
  changed: "Die Regel wurde geändert.",
  at_rest: "Die Base war archiviert oder die Tabelle im Papierkorb.",
  import: "Der Tag war beim Import schon erreicht.",
  automation: "Eine Regel hat den Tag gesetzt.",
  calculated: "Der Tag war beim Neuberechnen schon erreicht.",
  entry_unavailable: "Der Eintrag war nicht mehr erreichbar.",
  not_editable: "Der Eintrag durfte nicht bearbeitet werden.",
  missing_fields: "Der Aufgabe fehlen Pflichtfelder.",
  value_unavailable: "Der Wert steht nicht mehr zur Wahl.",
  recipient_unavailable: "Die Person sieht die Base nicht mehr.",
  base_locked: "Die Base war gesperrt.",
  webhook_paused: "Der Webhook war pausiert oder konnte nicht senden.",
  error: "Ein unerwarteter Fehler ist aufgetreten.",
  unchanged: "Das Feld hatte den Wert schon.",
  no_recipient: "Niemand stand im Feld.",
};

export function runText({
  status,
  reason,
}: {
  status: AutomationRunStatus;
  reason: BaseAutomationRunReason | null;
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
