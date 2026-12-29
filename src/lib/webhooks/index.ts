import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";
import { lockVersion, type VersionConflict } from "@/lib/db/version";
import { getInstanceSetting } from "@/lib/instance-settings";
import { DELIVERY_JOB, enqueue } from "@/lib/jobs";
import { clientHasPlacePermission, clientMayAutomate } from "@/lib/permissions";
import { blockList, isAllowedAddress, literalAddress } from "./address";
import type { BaseWebhookMessage, WebhookMessage } from "./payload";
import {
  type AUTOMATION_EVENT,
  BASE_WEBHOOK_EVENTS,
  MAX_WEBHOOKS,
  normalizeWebhookUrl,
  TEST_EVENT,
  WEBHOOK_EVENTS,
  WEBHOOK_PAYLOAD_VERSION,
  WEBHOOK_URL_MAX_LENGTH,
  type BaseWebhookEvent,
  type DeliveryError,
  type DeliveryStatus,
  type PauseReason,
  type WebhookEvent,
} from "./rules";
import { createWebhookSecret, encryptWebhookSecret } from "./signature";

export { deliverWebhook, tendWebhooks } from "./deliver";
export type { BaseWebhookMessage, WebhookMessage } from "./payload";
export * from "./rules";

/**
 * Outgoing webhooks of a project or a base. Everything here needs project.manage, and a token the right to automate
 * as well, because a webhook is a way out of the place that outlives the token. Nobody else sees that there
 * are webhooks, which is why they are not in the sequence of changes either.
 *
 * A webhook runs for the account that created it or changed it last, and only sends what that one
 * may read, with a token within its restriction (app.token_spans). The events arise in the database
 * (app.raise_task_events, app.raise_entry_events), the worker sends them.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Hook = {
  id: string;
  url: string;
  active: boolean;
  /** Null while it is active. */
  pauseReason: PauseReason | null;
  pausedAt: string | null;
  /** The account it runs for. */
  account: { id: string; name: string };
  /** Of the agent whose token created it or changed it last, null when the account did so in person. */
  tokenName: string | null;
  createdAt: string;
  version: number;
};
export type Webhook = Hook & { projectId: string; events: WebhookEvent[] };
export type BaseWebhook = Hook & {
  baseId: string;
  events: BaseWebhookEvent[];
  /**
   * Null for all tables. One in the trash stays and rests, one that is deleted for good is taken out, and with
   * none left the webhook tells of nothing.
   */
  tableIds: string[] | null;
};

/** An entry of the log: one event, about its last attempt. Never what was sent or answered. */
export type WebhookDelivery<Event = WebhookEvent> = {
  /** The id the receiver gets in the header webhook-id. */
  id: string;
  event: Event | typeof AUTOMATION_EVENT | typeof TEST_EVENT;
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

type OneOf = Webhook | BaseWebhook;
/** Where webhooks are and how they are read there. */
type Kind<W extends OneOf> = {
  place: "project" | "base";
  /** The column of webhook with the id of the place. */
  column: "project_id" | "base_id";
  /** SQL of what only a webhook w of this kind has. */
  columns: string;
  events: readonly W["events"][number][];
};
const PROJECT: Kind<Webhook> = {
  place: "project",
  column: "project_id",
  columns: 'w.project_id AS "projectId"',
  events: WEBHOOK_EVENTS,
};
const BASE: Kind<BaseWebhook> = {
  place: "base",
  column: "base_id",
  columns: 'w.base_id AS "baseId", w.table_ids AS "tableIds"',
  events: BASE_WEBHOOK_EVENTS,
};

const webhookColumns = ({
  columns,
}: Pick<Kind<OneOf>, "columns">) => `w.id, ${columns}, w.url, w.events,
  w.paused_at IS NULL AS active, w.pause_reason AS "pauseReason", ${instant("w.paused_at")} AS "pausedAt",
  (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = w.account_id) AS account,
  w.token_name AS "tokenName",
  ${instant("w.created_at")} AS "createdAt", w.version`;

const DELIVERY_COLUMNS = `d.id, d.event, d.status, d.attempts, d.response_status AS "responseStatus",
  d.duration_ms AS "durationMs", d.error, ${instant("d.created_at")} AS "createdAt",
  ${instant("d.attempted_at")} AS "attemptedAt",
  CASE WHEN d.status = 'pending' THEN ${instant("GREATEST(d.next_attempt_at, w.retry_at)")} END AS "nextAttemptAt"`;

export type WebhookRefusal = { status: "not_found" | "forbidden" };
export type InvalidWebhook = {
  status: "invalid";
  field: "url" | "events" | "tableIds";
  message: string;
};

/** Why the actor may not manage the webhooks of the place, null when it may. */
async function refusal(
  client: PoolClient,
  { place }: Pick<Kind<OneOf>, "place">,
  placeId: string,
): Promise<WebhookRefusal | null> {
  const may = (permission: "project.view" | "project.manage") =>
    clientHasPlacePermission(client, place, placeId, permission);
  if (!(await may("project.view"))) return { status: "not_found" };
  return (await may("project.manage")) && (await clientMayAutomate(client))
    ? null
    : { status: "forbidden" };
}

const selectWebhook = async <W extends OneOf>(
  client: PoolClient,
  kind: Kind<W>,
  placeId: string,
  webhookId: string,
): Promise<W | null> =>
  (UUID.test(webhookId)
    ? (
        await client.query<W>(
          `SELECT ${webhookColumns(kind)} FROM webhook w WHERE w.${kind.column} = $1 AND w.id = $2`,
          [placeId, webhookId],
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

/** Each event once, in the order of the kind. */
function checkEvents<W extends OneOf>(
  { events: known }: Kind<W>,
  raw: readonly string[],
): { events: string[] } | InvalidWebhook {
  const events = known.filter((event) => raw.includes(event));
  return events.length > 0
    ? { events }
    : { status: "invalid", field: "events", message: "Choose an event." };
}

/** kept are those that the webhook has already, one of them can be in the trash. */
async function checkTables(
  client: PoolClient,
  baseId: string,
  raw: readonly string[] | null,
  kept: readonly string[] = [],
): Promise<{ tableIds: string[] | null } | InvalidWebhook> {
  if (raw === null) return { tableIds: null };
  const invalid = (message: string): InvalidWebhook => ({
    status: "invalid",
    field: "tableIds",
    message,
  });
  const tableIds = [...new Set(raw.map((id) => id.toLowerCase()))];
  if (tableIds.length === 0) {
    return invalid("Choose a table, or null for all of them.");
  }
  const { rows } = await client.query<{ id: string }>(
    "SELECT id FROM base_table WHERE base_id = $1",
    [baseId],
  );
  const known = new Set([...kept, ...rows.map(({ id }) => id)]);
  return tableIds.every((id) => known.has(id))
    ? { tableIds }
    : invalid("Only tables of this base.");
}

const callWorker = (client: PoolClient, webhookId: string) =>
  enqueue(DELIVERY_JOB, { webhookId }, { client });

/** The time of creation in microseconds and the id of the last webhook of a page. */
export type WebhookCursor = { key: string; id: string };
export type ListWebhooksResult<W extends OneOf = Webhook> =
  { status: "ok"; items: W[]; next: WebhookCursor | null } | WebhookRefusal;

function list<W extends OneOf>(
  kind: Kind<W>,
  actor: Actor,
  placeId: string,
  input: { limit: number; after: WebhookCursor | null } = {
    limit: MAX_WEBHOOKS,
    after: null,
  },
): Promise<ListWebhooksResult<W>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    const key = "(extract(epoch FROM w.created_at) * 1000000)::bigint";
    // One extra row tells whether another page follows.
    const { rows } = await client.query<W & { key: string }>(
      `SELECT ${webhookColumns(kind)}, ${key}::text AS key FROM webhook w
        WHERE w.${kind.column} = $1
          AND ($2::bigint IS NULL OR (${key}, w.id) > ($2::bigint, $3::uuid))
        ORDER BY w.created_at, w.id LIMIT $4`,
      [
        placeId,
        input.after?.key ?? null,
        input.after?.id ?? null,
        input.limit + 1,
      ],
    );
    const items = rows.slice(0, input.limit).map(({ key, ...webhook }) => ({
      key,
      webhook: webhook as unknown as W,
    }));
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

export type CreateWebhookResult<W extends OneOf = Webhook> =
  /** secret is the only copy that is ever handed out. */
  | { status: "created"; webhook: W; secret: string }
  | WebhookRefusal
  | InvalidWebhook
  | { status: "limit_reached" };

type NewWebhook = {
  url: string;
  events: readonly string[];
  tableIds?: readonly string[] | null;
};

/** Adds an active webhook that runs for the acting account. */
async function create<W extends OneOf>(
  kind: Kind<W>,
  actor: Actor,
  placeId: string,
  input: NewWebhook,
): Promise<CreateWebhookResult<W>> {
  // Not inside the transaction: it takes a connection of its own.
  const allowed = await getInstanceSetting("webhooks.allowed_networks");
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    const address = checkUrl(input.url, allowed);
    if ("status" in address) return address;
    const chosen = checkEvents(kind, input.events);
    if ("status" in chosen) return chosen;
    const tables = await checkTables(client, placeId, input.tableIds ?? null);
    if ("status" in tables) return tables;
    // One after the other, so that two cannot both pass the limit.
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
      [`webhooks:${placeId.toLowerCase()}`],
    );
    const existing = await client.query<{ count: number }>(
      `SELECT count(*)::integer AS count FROM webhook WHERE ${kind.column} = $1`,
      [placeId],
    );
    if (existing.rows[0]!.count >= MAX_WEBHOOKS) {
      return { status: "limit_reached" as const };
    }
    const secret = createWebhookSecret();
    const id = randomUUID();
    await client.query(
      `INSERT INTO webhook (id, workspace_id, ${kind.column}, account_id, url, events, secret, table_ids)
       SELECT $1, p.workspace_id, p.id, $3, $4, $5, $6, $7 FROM place p WHERE p.id = $2`,
      [
        id,
        placeId,
        actor.accountId,
        address.url,
        chosen.events,
        await encryptWebhookSecret(secret),
        tables.tableIds,
      ],
    );
    const webhook = (await selectWebhook(client, kind, placeId, id))!;
    return { status: "created" as const, webhook, secret };
  });
}

export type ChangeWebhookResult<W extends OneOf = Webhook> =
  | { status: "changed"; webhook: W }
  | WebhookRefusal
  | InvalidWebhook
  | VersionConflict;

/**
 * Changes what is given: address, events, tables, or active to pause and to resume. From then on the
 * webhook runs for the acting account. What still waits is dropped with a pause, and when another
 * account or a token takes over, because it was chosen by what the former one may read.
 */
async function change<W extends OneOf>(
  kind: Kind<W>,
  actor: Actor,
  placeId: string,
  webhookId: string,
  change: Partial<NewWebhook> & { active?: boolean; version: number },
): Promise<ChangeWebhookResult<W>> {
  const allowed = await getInstanceSetting("webhooks.allowed_networks");
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    if (!(await selectWebhook(client, kind, placeId, webhookId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(
      client,
      "webhook",
      webhookId,
      change.version,
    );
    if (conflict) return conflict;
    const before = (await selectWebhook(client, kind, placeId, webhookId))!;
    // The stored address may stay, even if it would be refused now.
    const address =
      change.url === undefined || change.url === before.url
        ? before
        : checkUrl(change.url, allowed);
    if ("status" in address) return address;
    const chosen =
      change.events === undefined ? before : checkEvents(kind, change.events);
    if ("status" in chosen) return chosen;
    const current = "tableIds" in before ? before.tableIds : null;
    const tables =
      change.tableIds === undefined
        ? { tableIds: current }
        : await checkTables(client, placeId, change.tableIds, current ?? []);
    if ("status" in tables) return tables;
    const active = change.active ?? before.active;
    const tokenBefore = await client.query<{ token: string | null }>(
      "SELECT token_id AS token FROM webhook WHERE id = $1",
      [webhookId],
    );
    const written = await client.query<{ token: string | null }>(
      `UPDATE webhook
          SET account_id = $2, url = $3, events = $4, table_ids = $6, failures = 0, retry_at = NULL,
              paused_at = CASE WHEN NOT $5 THEN COALESCE(paused_at, now()) END,
              pause_reason = CASE WHEN NOT $5 THEN COALESCE(pause_reason, 'manual') END
        WHERE id = $1
       RETURNING token_id AS token`,
      [
        webhookId,
        actor.accountId,
        address.url,
        chosen.events,
        active,
        tables.tableIds,
      ],
    );
    const { token } = written.rows[0]!;
    if (
      !active ||
      before.account.id !== actor.accountId ||
      (token !== null && token !== tokenBefore.rows[0]!.token)
    ) {
      await client.query(
        `UPDATE webhook_delivery SET status = 'canceled', payload = NULL
          WHERE webhook_id = $1 AND status = 'pending'`,
        [webhookId],
      );
    } else {
      // What waited for the next attempt gets one now.
      await callWorker(client, webhookId);
    }
    const webhook = (await selectWebhook(client, kind, placeId, webhookId))!;
    return { status: "changed" as const, webhook };
  });
}

export type RemoveWebhookResult =
  { status: "removed" } | WebhookRefusal | VersionConflict;

/** Deletes a webhook with its log and everything that still waits. */
function remove(
  kind: Kind<OneOf>,
  actor: Actor,
  placeId: string,
  webhookId: string,
  version: number,
): Promise<RemoveWebhookResult> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    if (!(await selectWebhook(client, kind, placeId, webhookId))) {
      return { status: "not_found" as const };
    }
    const conflict = await lockVersion(client, "webhook", webhookId, version);
    if (conflict) return conflict;
    await client.query("DELETE FROM webhook WHERE id = $1", [webhookId]);
    return { status: "removed" as const };
  });
}

const selectDelivery = async <Event>(client: PoolClient, id: string) =>
  (
    await client.query<WebhookDelivery<Event>>(
      `SELECT ${DELIVERY_COLUMNS} FROM webhook_delivery d JOIN webhook w ON w.id = d.webhook_id
        WHERE d.id = $1`,
      [id],
    )
  ).rows[0]!;

export type TestWebhookResult<Event = WebhookEvent> =
  { status: "requested"; delivery: WebhookDelivery<Event> } | WebhookRefusal;

/**
 * Sends a message without content, also while the webhook is paused. It is tried once and counts for
 * nothing. The worker sends it, the log tells what became of it.
 */
function test<W extends OneOf>(
  kind: Kind<W>,
  actor: Actor,
  placeId: string,
  webhookId: string,
): Promise<TestWebhookResult<W["events"][number]>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    if (!(await selectWebhook(client, kind, placeId, webhookId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<{
      place: { id: string; name: string };
      account: { id: string; name: string };
      tokenName: string | null;
    }>(
      `SELECT json_build_object('id', p.id, 'name', p.name) AS place,
              (SELECT json_build_object('id', u.id, 'name', u.name) FROM auth_user u WHERE u.id = $2) AS account,
              (SELECT t.name FROM api_token t WHERE t.id = app.acting_token()) AS "tokenName"
         FROM ${kind.place} p WHERE p.id = $1`,
      [placeId, actor.accountId],
    );
    const { place, account, tokenName } = rows[0]!;
    const by = {
      type: tokenName === null ? "account" : "agent",
      tokenName,
      account,
    } as const;
    const head = {
      version: WEBHOOK_PAYLOAD_VERSION,
      id: randomUUID(),
      type: TEST_EVENT,
      timestamp: new Date().toISOString(),
    } as const;
    const message: WebhookMessage | BaseWebhookMessage =
      kind.place === "project"
        ? { ...head, data: { project: place, actor: by } }
        : { ...head, data: { base: place, actor: by } };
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
export type ListDeliveriesResult<Event = WebhookEvent> =
  | {
      status: "ok";
      items: WebhookDelivery<Event>[];
      next: DeliveryCursor | null;
    }
  | WebhookRefusal;

/** The log of a webhook, the last event first. Entries end after 30 days. */
function listDeliveries<W extends OneOf>(
  kind: Kind<W>,
  actor: Actor,
  placeId: string,
  webhookId: string,
  input: { limit: number; after: DeliveryCursor | null },
): Promise<ListDeliveriesResult<W["events"][number]>> {
  return withActingAccount(actor, async (client) => {
    const refused = await refusal(client, kind, placeId);
    if (refused) return refused;
    if (!(await selectWebhook(client, kind, placeId, webhookId))) {
      return { status: "not_found" as const };
    }
    const { rows } = await client.query<
      WebhookDelivery<W["events"][number]> & { seq: string }
    >(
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

type Page<After> = { limit: number; after: After | null };
type Version = { version: number };
type ProjectInput = { url: string; events: readonly WebhookEvent[] };
type BaseInput = {
  url: string;
  events: readonly BaseWebhookEvent[];
  /** Null or left out for all tables. */
  tableIds?: readonly string[] | null;
};
type Changed<Input> = Partial<Input> & { active?: boolean } & Version;

export const listWebhooks = (
  actor: Actor,
  projectId: string,
  page?: Page<WebhookCursor>,
) => list(PROJECT, actor, projectId, page);
export const createWebhook = (
  actor: Actor,
  projectId: string,
  input: ProjectInput,
) => create(PROJECT, actor, projectId, input);
export const changeWebhook = (
  actor: Actor,
  projectId: string,
  id: string,
  input: Changed<ProjectInput>,
) => change(PROJECT, actor, projectId, id, input);
export const removeWebhook = (
  actor: Actor,
  projectId: string,
  id: string,
  version: number,
) => remove(PROJECT, actor, projectId, id, version);
export const testWebhook = (actor: Actor, projectId: string, id: string) =>
  test(PROJECT, actor, projectId, id);
export const listWebhookDeliveries = (
  actor: Actor,
  projectId: string,
  id: string,
  page: Page<DeliveryCursor>,
) => listDeliveries(PROJECT, actor, projectId, id, page);

export const listBaseWebhooks = (
  actor: Actor,
  baseId: string,
  page?: Page<WebhookCursor>,
) => list(BASE, actor, baseId, page);
export const createBaseWebhook = (
  actor: Actor,
  baseId: string,
  input: BaseInput,
) => create(BASE, actor, baseId, input);
export const changeBaseWebhook = (
  actor: Actor,
  baseId: string,
  id: string,
  input: Changed<BaseInput>,
) => change(BASE, actor, baseId, id, input);
export const removeBaseWebhook = (
  actor: Actor,
  baseId: string,
  id: string,
  version: number,
) => remove(BASE, actor, baseId, id, version);
export const testBaseWebhook = (actor: Actor, baseId: string, id: string) =>
  test(BASE, actor, baseId, id);
export const listBaseWebhookDeliveries = (
  actor: Actor,
  baseId: string,
  id: string,
  page: Page<DeliveryCursor>,
) => listDeliveries(BASE, actor, baseId, id, page);

/**
 * Keeps the rest of the transaction from raising events, for webhooks as well as for notifications
 * (app.queue_notification). For an import: it takes over what already existed, often thousands of
 * tasks or entries at once and comments of others, and is nothing that just happened.
 */
export async function muteWebhooks(
  client: Pick<PoolClient, "query">,
): Promise<void> {
  await client.query("SELECT set_config('buketz.webhooks', 'off', true)");
}
