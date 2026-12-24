"use server";

import { refresh } from "next/cache";
import { actor, field } from "@/app/_ui/field-actions";
import {
  activeAnswer,
  changeAnswer,
  createAnswer,
  removeAnswer,
  type PlaceTexts,
} from "@/app/_ui/webhooks/answers";
import type { WebhookFormState } from "@/app/_ui/webhooks/forms";
import {
  changeWebhook,
  createWebhook,
  MAX_WEBHOOKS,
  normalizeEvents,
  removeWebhook,
  testWebhook,
  type WebhookEvent,
} from "@/lib/webhooks";
import { deliveryItem, deliveryPage } from "./delivery-data";

const TEXTS: PlaceTexts = {
  forbidden:
    "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter des Projekts.",
  limit: `Dieses Projekt hat schon ${MAX_WEBHOOKS} Webhooks. Lösche zuerst einen.`,
};

type Input = { url: string; events: WebhookEvent[] };
type State = WebhookFormState<Input>;

const entered = (form: FormData): Input => ({
  url: field(form, "url"),
  events: normalizeEvents(form.getAll("events") as WebhookEvent[]),
});

export async function createWebhookAction(
  _previous: State,
  form: FormData,
): Promise<State> {
  const input = entered(form);
  const result = await createWebhook(
    await actor(),
    field(form, "projectId"),
    input,
  );
  return createAnswer(result, input, TEXTS);
}

export async function changeWebhookAction(
  _previous: State,
  form: FormData,
): Promise<State> {
  const input = entered(form);
  const result = await changeWebhook(
    await actor(),
    field(form, "projectId"),
    field(form, "webhookId"),
    { ...input, version: Number(field(form, "version")) },
  );
  return changeAnswer(result, input, TEXTS);
}

/** Pauses or resumes. */
export async function setActiveAction(
  _previous: State,
  form: FormData,
): Promise<State> {
  const active = field(form, "active") === "true";
  const result = await changeWebhook(
    await actor(),
    field(form, "projectId"),
    field(form, "webhookId"),
    { active, version: Number(field(form, "version")) },
  );
  return activeAnswer(result.status, active, TEXTS);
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
  return removeAnswer(result.status, TEXTS);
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
