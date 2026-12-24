import {
  AUTOMATION_EVENT,
  TEST_EVENT,
  type BaseWebhookEvent,
} from "@/lib/webhooks/rules";

export const EVENT_LABELS: Record<
  BaseWebhookEvent | typeof AUTOMATION_EVENT | typeof TEST_EVENT,
  string
> = {
  "entry.created": "Eintrag angelegt",
  "entry.changed": "Eintrag geändert",
  "entry.deleted": "Eintrag gelöscht",
  "entry.restored": "Eintrag zurückgeholt",
  "entry.commented": "Eintrag kommentiert",
  [AUTOMATION_EVENT]: "Von einer Regel ausgelöst",
  [TEST_EVENT]: "Testnachricht",
};
