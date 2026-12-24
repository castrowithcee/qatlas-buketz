import { entryTime } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/entry-time";
import type { WebhookDelivery } from "@/lib/webhooks";
import { ERROR_LABELS } from "./labels";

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

export function deliveryItem<Event>(
  entry: WebhookDelivery<Event>,
  event: string,
): DeliveryItem {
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
    event,
    time: entryTime(entry.createdAt),
    pending: entry.status === "pending",
    failed: entry.status === "failed" || retrying,
    result: entry.error ? `${result}: ${ERROR_LABELS[entry.error]}` : result,
    detail: facts.join(" · "),
  };
}
