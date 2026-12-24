"use server";

import { refresh } from "next/cache";
import { actor, field } from "@/app/_ui/field-actions";
import {
  changeWebhook,
  createWebhook,
  MAX_WEBHOOKS,
  normalizeEvents,
  normalizeWebhookUrl,
  removeWebhook,
  testWebhook,
  WEBHOOK_URL_MAX_LENGTH,
  type InvalidWebhook,
  type WebhookEvent,
} from "@/lib/webhooks";
import { deliveryItem, deliveryPage } from "./delivery-data";

export type WebhookFormState = {
  tone: "info" | "error";
  message: string;
  /** The input the message belongs to. */
  field?: InvalidWebhook["field"];
  /** What was entered and not accepted. */
  entered?: { url: string; events: WebhookEvent[] };
  /** The only time the secret leaves the server. */
  secret?: string;
} | null;

const FORBIDDEN =
  "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter des Projekts.";
const GONE = "Diesen Webhook gibt es nicht mehr. Lade die Seite neu.";
const CONFLICT =
  "Der Webhook wurde inzwischen geändert. Der aktuelle Stand ist geladen, prüfe ihn und versuche es erneut.";

const entered = (form: FormData) => ({
  url: field(form, "url"),
  events: normalizeEvents(form.getAll("events") as WebhookEvent[]),
});

function invalid(result: InvalidWebhook, url: string): string {
  if (result.field === "events") return "Wähle mindestens ein Ereignis.";
  return normalizeWebhookUrl(url) === null
    ? `Gib eine Adresse mit http oder https ein, ohne Zugangsdaten und mit höchstens ${WEBHOOK_URL_MAX_LENGTH} Zeichen.`
    : "Adressen in privaten Netzen und auf dem Server selbst sind nicht erlaubt.";
}

export async function createWebhookAction(
  _previous: WebhookFormState,
  form: FormData,
): Promise<WebhookFormState> {
  const input = entered(form);
  const result = await createWebhook(
    await actor(),
    field(form, "projectId"),
    input,
  );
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
        ? invalid(result, input.url)
        : result.status === "limit_reached"
          ? `Dieses Projekt hat schon ${MAX_WEBHOOKS} Webhooks. Lösche zuerst einen.`
          : FORBIDDEN,
    field: result.status === "invalid" ? result.field : undefined,
    entered: input,
  };
}

export async function changeWebhookAction(
  _previous: WebhookFormState,
  form: FormData,
): Promise<WebhookFormState> {
  const input = entered(form);
  const result = await changeWebhook(
    await actor(),
    field(form, "projectId"),
    field(form, "webhookId"),
    { ...input, version: Number(field(form, "version")) },
  );
  if (result.status === "changed") {
    refresh();
    return { tone: "info", message: "Gespeichert." };
  }
  if (result.status === "version_conflict") refresh();
  return {
    tone: "error",
    message:
      result.status === "invalid"
        ? invalid(result, input.url)
        : {
            version_conflict: CONFLICT,
            forbidden: FORBIDDEN,
            not_found: GONE,
          }[result.status],
    field: result.status === "invalid" ? result.field : undefined,
    entered: input,
  };
}

/** Pauses or resumes. */
export async function setActiveAction(
  _previous: WebhookFormState,
  form: FormData,
): Promise<WebhookFormState> {
  const active = field(form, "active") === "true";
  const result = await changeWebhook(
    await actor(),
    field(form, "projectId"),
    field(form, "webhookId"),
    { active, version: Number(field(form, "version")) },
  );
  if (result.status === "changed") {
    refresh();
    return {
      tone: "info",
      message: active
        ? "Fortgesetzt."
        : "Pausiert. Was noch auf Zustellung wartete, ist verworfen.",
    };
  }
  if (result.status === "version_conflict") refresh();
  return {
    tone: "error",
    message:
      result.status === "version_conflict"
        ? CONFLICT
        : result.status === "not_found"
          ? GONE
          : FORBIDDEN,
  };
}

/** Null once deleted, else why not. */
export async function removeWebhookAction(
  projectId: string,
  webhookId: string,
  version: number,
): Promise<string | null> {
  const result = await removeWebhook(
    await actor(),
    projectId,
    webhookId,
    version,
  );
  if (result.status === "removed" || result.status === "version_conflict") {
    refresh();
  }
  return result.status === "removed"
    ? null
    : {
        version_conflict: CONFLICT,
        forbidden: FORBIDDEN,
        not_found: GONE,
      }[result.status];
}

export async function testWebhookAction(projectId: string, webhookId: string) {
  const result = await testWebhook(await actor(), projectId, webhookId);
  if (result.status !== "requested") return null;
  refresh();
  return deliveryItem(result.delivery);
}

export async function loadDeliveriesAction(
  projectId: string,
  webhookId: string,
  after: string | null,
) {
  if (after !== null && !/^\d{1,18}$/.test(after)) return null;
  return deliveryPage(await actor(), projectId, webhookId, after);
}
