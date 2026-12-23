import type { Actor } from "@/lib/auth/actor";
import { listWebhookDeliveries, type WebhookDelivery } from "@/lib/webhooks";
import { entryTime } from "../../aufgaben/detail/entry-time";
import { ERROR_LABELS, EVENT_LABELS } from "./labels";

export const DELIVERY_PAGE = 10;

/** What the browser gets of an entry of the log: ready to show. */
export type DeliveryItem = {
  id: string;
  event: string;
  time: string;
  pending: boolean;
  failed: boolean;
  result: string;
  detail: string;
};

export function deliveryItem(entry: WebhookDelivery): DeliveryItem {
  const retrying = entry.status === "pending" && entry.attempts > 0;
  const result = {
    pending: retrying ? "Wird wiederholt" : "Wartet",
    delivered: "Zugestellt",
    failed: "Fehlgeschlagen",
    canceled: "Verworfen",
  }[entry.status];
  const facts = [
    entry.responseStatus !== null && `Antwortstatus ${entry.responseStatus}`,
    entry.durationMs !== null && `Dauer ${entry.durationMs} ms`,
    entry.attempts === 1 ? "1 Versuch" : `${entry.attempts} Versuche`,
    entry.nextAttemptAt !== null &&
      entry.attempts > 0 &&
      `Nächster Versuch ${entryTime(entry.nextAttemptAt)}`,
  ].filter(Boolean);
  return {
    id: entry.id,
    event: EVENT_LABELS[entry.event],
    time: entryTime(entry.createdAt),
    pending: entry.status === "pending",
    failed: entry.status === "failed" || retrying,
    result: entry.error ? `${result}: ${ERROR_LABELS[entry.error]}` : result,
    detail: facts.join(" · "),
  };
}

/** A page of the log, the newest first. Null without the right to read it. */
export async function deliveryPage(
  actor: Actor,
  projectId: string,
  webhookId: string,
  after: string | null,
) {
  const page = await listWebhookDeliveries(actor, projectId, webhookId, {
    limit: DELIVERY_PAGE,
    after: after === null ? null : { seq: after },
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map(deliveryItem),
    next: page.next?.seq ?? null,
  };
}
