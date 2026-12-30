import type { DeliveryError, PauseReason } from "@/lib/webhooks/rules";

export const pauseLabels = (
  place: "das Projekt" | "die Base",
): Record<PauseReason, string> => ({
  manual: "von Hand pausiert",
  failing: "der Empfänger antwortet nicht",
  access_lost: `das Konto darf ${place} nicht mehr verwalten`,
});

export const ERROR_LABELS: Record<DeliveryError, string> = {
  address: "Die Adresse ist nicht erreichbar oder nicht erlaubt.",
  connection: "Keine Verbindung zum Empfänger.",
  tls: "Die verschlüsselte Verbindung ist fehlgeschlagen.",
  timeout: "Der Empfänger hat nicht rechtzeitig geantwortet.",
  redirect: "Der Empfänger leitet weiter, dem folgt Qatlas One nicht.",
  status: "Der Empfänger hat mit einem Fehler geantwortet.",
  secret: "Das Geheimnis lässt sich nicht mehr lesen. Lege den Webhook neu an.",
};
