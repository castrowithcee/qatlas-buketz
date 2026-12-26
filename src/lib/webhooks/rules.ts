/** What a webhook can be and what its log says. Without server code, forms use it too. */

/**
 * task.updated is every change that has no event of its own, so one change never arrives twice.
 * The names are part of the contract with the receivers and stay.
 */
export const WEBHOOK_EVENTS = [
  "task.created",
  "task.updated",
  "task.status_changed",
  "task.field_changed",
  "task.deleted",
  "task.restored",
  "comment.created",
] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];
/**
 * Those of a webhook of a base. What one transaction does to an entry is one event: entry.created stands for its
 * first values and links too, entry.changed has all fields that changed.
 */
export const BASE_WEBHOOK_EVENTS = [
  "entry.created",
  "entry.changed",
  "entry.deleted",
  "entry.restored",
  "entry.commented",
] as const;
export type BaseWebhookEvent = (typeof BASE_WEBHOOK_EVENTS)[number];
/**
 * Of the payload. app.webhook_payload and app.base_webhook_payload write the same number, tests/compat holds a
 * sample of each.
 */
export const WEBHOOK_PAYLOAD_VERSION = 1;
/** Only sent on request, whatever events the webhook is for. */
export const TEST_EVENT = "webhook.test";
/** Only sent by a rule of the project or base whose action names the webhook, whatever events that is for. */
export const AUTOMATION_EVENT = "automation.triggered";

export const WEBHOOK_URL_MAX_LENGTH = 2000;
/** Per project or base, because every change goes out once for each of them. */
export const MAX_WEBHOOKS = 20;

/**
 * manual: by a manager. failing: the receiver did not accept anything for too long. access_lost:
 * the account the webhook runs for may not manage the project or base any more.
 */
export const PAUSE_REASONS = ["manual", "failing", "access_lost"] as const;
export type PauseReason = (typeof PAUSE_REASONS)[number];

export const DELIVERY_STATUSES = [
  "pending",
  "delivered",
  "failed",
  "canceled",
] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/**
 * Why an attempt failed. address covers names that do not exist and addresses that are not
 * allowed alike: telling them apart would tell which names exist in the network of the server.
 */
export const DELIVERY_ERRORS = [
  "address",
  "connection",
  "tls",
  "timeout",
  "redirect",
  "status",
  "secret",
] as const;
export type DeliveryError = (typeof DELIVERY_ERRORS)[number];

const RETRY_SECONDS = [10, 30, 120, 600, 1800, 3600, 7200, 14_400, 28_800];

/** Seconds until the next attempt after so many failed ones in a row, null for no more. */
export const retryDelay = (failures: number): number | null =>
  RETRY_SECONDS[failures - 1] ?? null;

/** The address in its normal form; null unless it is http or https without credentials. */
export function normalizeWebhookUrl(raw: string): string | null {
  const url = URL.parse(raw.trim());
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  if (url.username || url.password) return null;
  // Never sent to a server.
  url.hash = "";
  return url.href.length <= WEBHOOK_URL_MAX_LENGTH ? url.href : null;
}

/** Each event once, in the order above. */
export const normalizeEvents = (
  events: readonly WebhookEvent[],
): WebhookEvent[] => WEBHOOK_EVENTS.filter((event) => events.includes(event));
