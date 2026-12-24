import {
  DELIVERY_PAGE,
  deliveryItem as item,
} from "@/app/_ui/webhooks/delivery";
import type { Actor } from "@/lib/auth/actor";
import {
  listBaseWebhookDeliveries,
  type BaseWebhookEvent,
  type WebhookDelivery,
} from "@/lib/webhooks";
import { EVENT_LABELS } from "./labels";

export type { DeliveryItem } from "@/app/_ui/webhooks/delivery";

export const deliveryItem = (entry: WebhookDelivery<BaseWebhookEvent>) =>
  item(entry, EVENT_LABELS[entry.event]);

/** A page of the log, the newest first. Null without the right to read it. */
export async function deliveryPage(
  actor: Actor,
  baseId: string,
  webhookId: string,
  after: string | null,
) {
  const page = await listBaseWebhookDeliveries(actor, baseId, webhookId, {
    limit: DELIVERY_PAGE,
    after: after === null ? null : { seq: after },
  });
  if (page.status !== "ok") return null;
  return {
    items: page.items.map(deliveryItem),
    next: page.next?.seq ?? null,
  };
}
