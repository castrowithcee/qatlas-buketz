import type { ActionType, TriggerType } from "@/lib/automations/rules";

export const TRIGGER_LABELS: Record<TriggerType, string> = {
  "task.created": "Aufgabe angelegt",
  "task.status_changed": "Status geändert",
  "task.field_changed": "Feld geändert",
  "task.planned_reached": "Termin erreicht",
  "task.deadline_reached": "Deadline erreicht",
};

export const ACTION_LABELS: Record<ActionType, string> = {
  set_field: "Feld setzen",
  create_task: "Aufgabe anlegen",
  notify: "Person benachrichtigen",
  call_webhook: "Webhook auslösen",
};
