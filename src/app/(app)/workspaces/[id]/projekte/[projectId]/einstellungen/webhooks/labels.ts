import {
  AUTOMATION_EVENT,
  TEST_EVENT,
  type WebhookEvent,
} from "@/lib/webhooks/rules";

export const EVENT_LABELS: Record<
  WebhookEvent | typeof AUTOMATION_EVENT | typeof TEST_EVENT,
  string
> = {
  "task.created": "Aufgabe angelegt",
  "task.updated": "Aufgabe geändert (übrige Änderungen)",
  "task.status_changed": "Status gewechselt",
  "task.field_changed": "Feldwert geändert",
  "task.deleted": "Aufgabe gelöscht",
  "task.restored": "Aufgabe wiederhergestellt",
  "comment.created": "Kommentar angelegt",
  [AUTOMATION_EVENT]: "Von einer Regel ausgelöst",
  [TEST_EVENT]: "Testnachricht",
};
