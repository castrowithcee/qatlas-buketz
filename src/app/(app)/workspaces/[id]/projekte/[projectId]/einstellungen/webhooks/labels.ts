import {
  AUTOMATION_EVENT,
  TEST_EVENT,
  type DeliveryError,
  type PauseReason,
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

export const PAUSE_LABELS: Record<PauseReason, string> = {
  manual: "von Hand pausiert",
  failing: "der Empfänger antwortet nicht",
  access_lost: "das Konto darf das Projekt nicht mehr verwalten",
};

export const ERROR_LABELS: Record<DeliveryError, string> = {
  address: "Die Adresse ist nicht erreichbar oder nicht erlaubt.",
  connection: "Keine Verbindung zum Empfänger.",
  tls: "Die verschlüsselte Verbindung ist fehlgeschlagen.",
  timeout: "Der Empfänger hat nicht rechtzeitig geantwortet.",
  redirect: "Der Empfänger leitet weiter, dem folgt Buketz nicht.",
  status: "Der Empfänger hat mit einem Fehler geantwortet.",
  secret: "Das Geheimnis lässt sich nicht mehr lesen. Lege den Webhook neu an.",
};
