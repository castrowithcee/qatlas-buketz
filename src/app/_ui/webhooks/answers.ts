import { refresh } from "next/cache";
import {
  normalizeWebhookUrl,
  WEBHOOK_URL_MAX_LENGTH,
} from "@/lib/webhooks/rules";
import type { WebhookFormState, WebhookInput } from "./forms";

/** What the actions of a project and of a base answer with. Server only. */

const GONE = "Diesen Webhook gibt es nicht mehr. Lade die Seite neu.";
const CONFLICT =
  "Der Webhook wurde inzwischen geändert. Der aktuelle Stand ist geladen, prüfe ihn und versuche es erneut.";

export type PlaceTexts = {
  forbidden: string;
  limit: string;
};
type Refusal = "forbidden" | "not_found" | "version_conflict";
type Invalid = { status: "invalid"; field: "url" | "events" | "tableIds" };

function invalid(field: Invalid["field"], url: string): string {
  if (field === "events") return "Wähle mindestens ein Ereignis.";
  if (field === "tableIds") {
    return "Wähle mindestens eine Tabelle oder „Alle Tabellen“.";
  }
  return normalizeWebhookUrl(url) === null
    ? `Gib eine Adresse mit http oder https ein, ohne Zugangsdaten und mit höchstens ${WEBHOOK_URL_MAX_LENGTH} Zeichen.`
    : "Adressen in privaten Netzen und auf dem Server selbst sind nicht erlaubt.";
}

const refusal = (status: Refusal, texts: PlaceTexts) =>
  ({
    version_conflict: CONFLICT,
    forbidden: texts.forbidden,
    not_found: GONE,
  })[status];

export function createAnswer<Input extends WebhookInput>(
  result:
    | { status: "created"; secret: string }
    | Invalid
    | { status: "limit_reached" | "forbidden" | "not_found" },
  input: Input,
  texts: PlaceTexts,
): WebhookFormState<Input> {
  if (result.status === "created") {
    refresh();
    return {
      tone: "info",
      message: "Webhook angelegt.",
      secret: result.secret,
    };
  }
  return {
    tone: "error",
    message:
      result.status === "invalid"
        ? invalid(result.field, input.url)
        : result.status === "limit_reached"
          ? texts.limit
          : texts.forbidden,
    field: result.status === "invalid" ? result.field : undefined,
    entered: input,
  };
}

export function changeAnswer<Input extends WebhookInput>(
  result: { status: "changed" | Refusal } | Invalid,
  input: Input,
  texts: PlaceTexts,
): WebhookFormState<Input> {
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status === "version_conflict") refresh();
  return {
    tone: "error",
    message:
      result.status === "invalid"
        ? invalid(result.field, input.url)
        : refusal(result.status, texts),
    field: result.status === "invalid" ? result.field : undefined,
    entered: input,
  };
}

/** Of a pause or a resume, which has nothing to be invalid. */
export function activeAnswer(
  status: "changed" | "invalid" | Refusal,
  active: boolean,
  texts: PlaceTexts,
): WebhookFormState<never> {
  if (status === "changed") {
    refresh();
    return {
      tone: "info",
      message: active
        ? "Fortgesetzt."
        : "Pausiert. Was noch auf Zustellung wartete, ist verworfen.",
    };
  }
  if (status === "version_conflict") refresh();
  return {
    tone: "error",
    message: refusal(status === "invalid" ? "forbidden" : status, texts),
  };
}

export function removeAnswer(
  status: "removed" | Refusal,
  texts: PlaceTexts,
): string | null {
  if (status === "removed" || status === "version_conflict") refresh();
  return status === "removed" ? null : refusal(status, texts);
}
