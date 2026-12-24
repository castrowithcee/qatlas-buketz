import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { getInstanceSetting } from "@/lib/instance-settings";
import { DELIVERY_JOB, enqueue } from "@/lib/jobs";
import { clientHasProjectPermission } from "@/lib/permissions";
import { blockList, isAllowedAddress, literalAddress } from "./address";
import type { WebhookMessage } from "./payload";
import {
  type AUTOMATION_EVENT,
  MAX_WEBHOOKS,
  normalizeEvents,
  normalizeWebhookUrl,
  TEST_EVENT,
  WEBHOOK_PAYLOAD_VERSION,
  WEBHOOK_URL_MAX_LENGTH,
  type DeliveryError,
  type DeliveryStatus,
  type PauseReason,
  type WebhookEvent,
} from "./rules";
import { createWebhookSecret, encryptWebhookSecret } from "./signature";

export { deliverWebhook, tendWebhooks } from "./deliver";
export type { WebhookMessage } from "./payload";
export * from "./rules";

/**
 * Outgoing webhooks of a project. Everything here needs project.manage and a person: a token never
 * gets this far, so that an agent cannot open a way out of the project. Nobody else sees that there
 * are webhooks, which is why they are not in the sequence of changes either.
 *
 * A webhook runs for the account that created it or changed it last, and only sends what that one
 * may read. The events arise in the database (app.raise_task_events), the worker sends them.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Webhook = {
  id: string;
  projectId: string;
  url: string;
  events: WebhookEvent[];
  active: boolean;
  /** Null while it is active. */
  pauseReason: PauseReason | null;
  pausedAt: string | null;
  /** The account it runs for. */
  account: { id: string; name: string };
  createdAt: string;
  version: number;
};

/** An entry of the log: one event, about its last attempt. Never what was sent or answered. */
export type WebhookDelivery = {
  /** The id the receiver gets in the header webhook-id. */
  id: string;
  event: WebhookEvent | typeof AUTOMATION_EVENT | typeof TEST_EVENT;
  status: DeliveryStatus;
  attempts: number;
  /** HTTP status of the answer, null without one. */
  responseStatus: number | null;
  durationMs: number | null;
  error: DeliveryError | null;
  createdAt: string;
  attemptedAt: string | null;
  /** Null once it is over. */
  nextAttemptAt: string | null;
};

const instant = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const WEBHOOK_COLUMNS = `w.id, w.project_id AS "projectId", w.url, w.events,
  w.paused_at IS NULL AS active, w.pause_reason AS "pauseReason", ${instant("w.paused_at")} AS "pausedAt",
  (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = w.account_id) AS account,
  ${instant("w.created_at")} AS "createdAt", w.version`;

const DELIVERY_COLUMNS = `d.id, d.event, d.status, d.attempts, d.response_status AS "responseStatus",
  d.duration_ms AS "durationMs", d.error, ${instant("d.created_at")} AS "createdAt",
  ${instant("d.attempted_at")} AS "attemptedAt",
  CASE WHEN d.status = 'pending' THEN ${instant("GREATEST(d.next_attempt_at, w.retry_at)")} END AS "nextAttemptAt"`;

export type WebhookRefusal = { status: "not_found" | "forbidden" };
export type InvalidWebhook = {
  status: "invalid";
  field: "url" | "events";
  message: string;
};

/** Why the actor may not manage the webhooks of the project, null when it may. */
async function refusal(
  client: PoolClient,
  actor: Actor,
  projectId: string,
): Promise<WebhookRefusal | null> {
  if (!(await clientHasProjectPermission(client, projectId, "project.view"))) {
    return { status: "not_found" };
  }
  return actor.tokenId === undefined &&
    (await clientHasProjectPermission(client, projectId, "project.manage"))
    ? null
    : { status: "forbidden" };
}

const selectWebhook = async (
  client: PoolClient,
  projectId: string,
  webhookId: string,
): Promise<Webhook | null> =>
  (UUID.test(webhookId)
    ? (
        await client.query<Webhook>(
          `SELECT ${WEBHOOK_COLUMNS} FROM webhook w WHERE w.project_id = $1 AND w.id = $2`,
          [projectId, webhookId],
        )
      ).rows[0]
    : undefined) ?? null;

/**
 * Names are only judged when a message goes out, because they can resolve to something else by then.
 * An address in the URL itself is refused at once.
 */
function checkUrl(
  raw: string,
  allowed: readonly string[],
): { url: string } | InvalidWebhook {
  const invalid = (message: string): InvalidWebhook => ({
    status: "invalid",
    field: "url",
    message,
  });
  const url = normalizeWebhookUrl(raw);
  if (url === null) {
    return invalid(
      `Expected an address with http or https, without credentials and of at most ${WEBHOOK_URL_MAX_LENGTH} characters.`,
    );
  }
  const address = literalAddress(new URL(url));
  return address === null || isAllowedAddress(address, blockList(allowed))
    ? { url }
    : invalid(
        "Addresses in private networks and on the server itself are not allowed.",
      );
}

function checkEvents(
  raw: readonly WebhookEvent[],
): { events: WebhookEvent[] } | InvalidWebhook {
  const events = normalizeEvents(raw);
  return events.length > 0
    ? { events }
    : { status: "invalid", field: "events", message: "Choose an event." };
}

const callWorker = (client: PoolClient, webhookId: string) =>
  enqueue(DELIVERY_JOB, { webhookId }, { client });

/** The time of creation in microseconds and the id of the last webhook of a page. */
export type WebhookCursor = { key: string; id: string };
export type ListWebhooksResult =
  | { status: "ok"; items: Webhook[]; next: WebhookCursor | null }
  | WebhookRefusal;

/** The webhooks of a project, the oldest first. */
export function listWebhooks(
  actor: Actor,
  projectId: string,
  input: { limit: number; after: WebhookCursor | null } = {
    limit: MAX_WEBHOOKS,
    after: null,
  },
): Promise<ListWebhooksResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    const key = "(extract(epoch FROM w.created_at) * 1000000)::bigint";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<Webhook & { key: string }>(
      `SELECT ${WEBHOOK_COLUMNS}, ${key}::text AS key FROM webhook w
        WHERE w.project_id = $1
          AND ($2::bigint IS NULL OR (${key}, w.id) > ($2::bigint, $3::uuid))
        ORDER BY w.created_at, w.id LIMIT $4`,
      [
        projectId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = rows
      .slice(0, input.limit)
      .map(({ key, ...webhook }) => ({ key, webhook }));
    const last = items.at(-1);
    return {
      status: "ok" as const,
      items: items.map(({ webhook }) => webhook),
      next:
        last && rows.length > input.limit
          ? { key: last.key, id: last.webhook.id }
          : null,
    };
  });
}

export type CreateWebhookResult =
  /** secret is the only copy that is ever handed out. */
  | { status: "created"; webhook: Webhook; secret: string }
  | WebhookRefusal
  | InvalidWebhook
  | { status: "limit_reached" };

/** Adds an active webhook that runs for the acting account. */
export async function createWebhook(
  actor: Actor,
  projectId: string,
  input: { url: string; events: readonly WebhookEvent[] },
): Promise<CreateWebhookResult> {
  // Not inside the transaction: it takes a connection of its own.
  const allowed = await getInstanceSetting("webhooks.allowed_networks");
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    const address = checkUrl(input.url, allowed);
    if ("status" in address) return address;
    const chosen = checkEvents(input.events);
    if ("status" in chosen) return chosen;
    // One after the other, so that two cannot both pass the limit.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`webhooks:${projectId.toLowerCase()}`],
    );
    const existing = await client.query<{ count: number }>(
      "SELECT count(*)::integer AS count FROM webhook WHERE project_id = $1",
      [projectId],
    );
    if (existing.rows[0]!.count >= MAX_WEBHOOKS) {
      return { status: "limit_reached" as const };
    }
    const secret = createWebhookSecret();
    const id = randomUUID();
    await client.query(
      `INSERT INTO webhook (id, workspace_id, project_id, account_id, url, events, secret)
       SELECT $1, p.workspace_id, p.id, $3, $4, $5, $6 FROM project p WHERE p.id = $2`,
      [
        id,
        projectId,
        actor.accountId,
        address.url,
        chosen.events,
        await encryptWebhookSecret(secret),
      ],
    );
    const webhook = (await selectWebhook(client, projectId, id))!;
    return { status: "created" as const, webhook, secret };
  });
}

export type ChangeWebhookResult =
  | { status: "changed"; webhook: Webhook }
  | WebhookRefusal
  | InvalidWebhook
  | VersionConflict;

/**
 * Changes what is given: address, events, or active to pause and to resume. From then on the
 * webhook runs for the acting account. What still waits is dropped with a pause, and when another
 * account takes over, because it was chosen by what the former one may read.
 */
export async function changeWebhook(
  actor: Actor,
  projectId: string,
  webhookId: string,
  change: {
    url?: string;
    events?: readonly WebhookEvent[];
    active?: boolean;
    version: number;
  },
): Promise<ChangeWebhookResult> {
  const allowed = await getInstanceSetting("webhooks.allowed_networks");
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    if (!(await selectWebhook(client, projectId, webhookId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "webhook",
      webhookId,
      change.version,
    );
    if (conflict) return conflict;
    const before = (await selectWebhook(client, projectId, webhookId))!;
    // The stored address may stay, even if it would be refused now.
    const address =
      change.url === undefined || change.url === before.url
        ? before
        : checkUrl(change.url, allowed);
    if ("status" in address) return address;
    const chosen =
      change.events === undefined ? before : checkEvents(change.events);
    if ("status" in chosen) return chosen;
    const active = change.active ?? before.active;
    await client.query(
      `UPDATE webhook
          SET account_id = $2, url = $3, events = $4, failures = 0, retry_at = NULL,
              paused_at = CASE WHEN NOT $5 THEN COALESCE(paused_at, now()) END,
              pause_reason = CASE WHEN NOT $5 THEN COALESCE(pause_reason, 'manual') END
        WHERE id = $1`,
      [webhookId, actor.accountId, address.url, chosen.events, active],
    );
    if (!active || before.account.id !== actor.accountId) {
      await client.query(
        `UPDATE webhook_delivery SET status = 'canceled', payload = NULL
          WHERE webhook_id = $1 AND status = 'pending'`,
        [webhookId],
      );
    } else {
      // What waited for the next attempt gets one now.
      await callWorker(client, webhookId);
    }
    const webhook = (await selectWebhook(client, projectId, webhookId))!;
    return { status: "changed" as const, webhook };
  });
}

export type RemoveWebhookResult =
  { status: "removed" } | WebhookRefusal | VersionConflict;

/** Deletes a webhook with its log and everything that still waits. */
export function removeWebhook(
  actor: Actor,
  projectId: string,
  webhookId: string,
  version: number,
): Promise<RemoveWebhookResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    if (!(await selectWebhook(client, projectId, webhookId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(client, "webhook", webhookId, version);
    if (conflict) return conflict;
    await client.query("DELETE FROM webhook WHERE id = $1", [webhookId]);
    return { status: "removed" as const };
  });
}

const selectDelivery = async (client: PoolClient, id: string) =>
  (
    await client.query<WebhookDelivery>(
      `SELECT ${DELIVERY_COLUMNS} FROM webhook_delivery d JOIN webhook w ON w.id = d.webhook_id
        WHERE d.id = $1`,
      [id],
    )
  ).rows[0]!;

export type TestWebhookResult =
  { status: "requested"; delivery: WebhookDelivery } | WebhookRefusal;

/**
 * Sends a message without content, also while the webhook is paused. It is tried once and counts for
 * nothing. The worker sends it, the log tells what became of it.
 */
export function testWebhook(
  actor: Actor,
  projectId: string,
  webhookId: string,
): Promise<TestWebhookResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    if (!(await selectWebhook(client, projectId, webhookId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{
      project: WebhookMessage["data"]["project"];
      account: { id: string; name: string };
    }>(
      `SELECT json_build_object('id', p.id, 'name', p.name) AS project,
              (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = $2) AS account
         FROM project p WHERE p.id = $1`,
      [projectId, actor.accountId],
    );
    const { project, account } = rows[0]!;
    const message: WebhookMessage = {
      version: WEBHOOK_PAYLOAD_VERSION,
      id: randomUUID(),
      type: TEST_EVENT,
      timestamp: new Date().toISOString(),
      data: { project, actor: { type: "account", tokenName: null, account } },
    };
    await client.query(
      `INSERT INTO webhook_delivery (id, webhook_id, workspace_id, event, payload)
       SELECT $1, w.id, w.workspace_id, $3, $4 FROM webhook w WHERE w.id = $2`,
      [message.id, webhookId, message.type, JSON.stringify(message)],
    );
    await callWorker(client, webhookId);
    return {
      status: "requested" as const,
      delivery: await selectDelivery(client, message.id),
    };
  });
}

export type DeliveryCursor = { seq: string };
export type ListDeliveriesResult =
  | { status: "ok"; items: WebhookDelivery[]; next: DeliveryCursor | null }
  | WebhookRefusal;

/** The log of a webhook, the last event first. Entries end after 30 days. */
export function listWebhookDeliveries(
  actor: Actor,
  projectId: string,
  webhookId: string,
  input: { limit: number; after: DeliveryCursor | null },
): Promise<ListDeliveriesResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, actor, projectId);
    if (refused) return refused;
    if (!(await selectWebhook(client, projectId, webhookId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<WebhookDelivery & { seq: string }>(
      `SELECT ${DELIVERY_COLUMNS}, d.seq
         FROM webhook_delivery d JOIN webhook w ON w.id = d.webhook_id
        WHERE d.webhook_id = $1 AND ($2::bigint IS NULL OR d.seq < $2)
        ORDER BY d.seq DESC LIMIT $3`,
      [webhookId, input.after?.seq ?? null, input.limit + 1],
    );
    const page = rows
      .slice(0, input.limit)
      .map(({ seq, ...delivery }) => ({ seq, delivery }));
    return {
      status: "ok" as const,
      items: page.map(({ delivery }) => delivery),
      next: rows.length > input.limit ? { seq: page.at(-1)!.seq } : null,
    };
  });
}

/**
 * Keeps the rest of the transaction from raising events, for webhooks as well as for notifications
 * (app.queue_notification). For an import: it takes over what already existed, often thousands of
 * tasks at once and comments of others, and is nothing that just happened.
 */
export async function muteWebhooks(
  client: Pick<PoolClient, "query">,
): Promise<void> {
  await client.query("SELECT set_config('buketz.webhooks', 'off', true)");
}
