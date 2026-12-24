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
  BASE_WEBHOOK_EVENTS,
  changeBaseWebhook,
  createBaseWebhook,
  MAX_WEBHOOKS,
  removeBaseWebhook,
  testBaseWebhook,
  type BaseWebhookEvent,
} from "@/lib/webhooks";
import { deliveryItem, deliveryPage } from "./delivery-data";

const TEXTS: PlaceTexts = {
  forbidden:
    "Dafür fehlt dir die Berechtigung. Wende dich an einen Verwalter der Base.",
  limit: `Diese Base hat schon ${MAX_WEBHOOKS} Webhooks. Lösche zuerst einen.`,
};

type Input = {
  url: string;
  events: BaseWebhookEvent[];
  /** Null for all tables. */
  tableIds: string[] | null;
};
type State = WebhookFormState<Input>;

const entered = (form: FormData): Input => ({
  url: field(form, "url"),
  events: BASE_WEBHOOK_EVENTS.filter((event) =>
    form.getAll("events").includes(event),
  ),
  tableIds:
    field(form, "tables") === "all"
      ? null
      : form.getAll("tableIds").map(String),
});

export async function createWebhookAction(
  _previous: State,
  form: FormData,
): Promise<State> {
  const input = entered(form);
  const result = await createBaseWebhook(
    await actor(),
    field(form, "baseId"),
    input,
  );
  return createAnswer(result, input, TEXTS);
}

export async function changeWebhookAction(
  _previous: State,
  form: FormData,
): Promise<State> {
  const input = entered(form);
  const result = await changeBaseWebhook(
    await actor(),
    field(form, "baseId"),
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
  const result = await changeBaseWebhook(
    await actor(),
    field(form, "baseId"),
    field(form, "webhookId"),
    { active, version: Number(field(form, "version")) },
  );
  return activeAnswer(result.status, active, TEXTS);
}

/** Null once deleted, else why not. */
export async function removeWebhookAction(
  baseId: string,
  webhookId: string,
  version: number,
): Promise<string | null> {
  const result = await removeBaseWebhook(
    await actor(),
    baseId,
    webhookId,
    version,
  );
  return removeAnswer(result.status, TEXTS);
}

export async function testWebhookAction(baseId: string, webhookId: string) {
  const result = await testBaseWebhook(await actor(), baseId, webhookId);
  if (result.status !== "requested") return null;
  refresh();
  return deliveryItem(result.delivery);
}

export async function loadDeliveriesAction(
  baseId: string,
  webhookId: string,
  after: string | null,
) {
  if (after !== null && !/^\d{1,18}$/.test(after)) return null;
  return deliveryPage(await actor(), baseId, webhookId, after);
}
