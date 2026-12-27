import type { BaseActionType, TriggerKind } from "./draft";

export const TRIGGER_LABELS: Record<TriggerKind, string> = {
  "entry.created": "Neuer Eintrag",
  "entry.field_changed": "Feld geändert",
  "entry.choice_changed": "Auswahl gewechselt",
  "entry.date_reached": "Datum erreicht",
  "entry.button_pressed": "Knopf gedrückt",
};
export const ACTION_LABELS: Record<BaseActionType, string> = {
  set_field: "Feld im Eintrag setzen",
  create_task: "Aufgabe anlegen",
  notify: "Person benachrichtigen",
  call_webhook: "Webhook auslösen",
};
