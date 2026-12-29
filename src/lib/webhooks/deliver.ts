import { randomUUID } from "node:crypto";
import { accountActor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { blockList, isAllowedAddress } from "./address";
import { retryDelay, TEST_EVENT } from "./rules";
import { send, type Outcome } from "./send";
import { decryptWebhookSecret, signatureHeaders } from "./signature";

/**
 * Sending, for the worker. The job names a webhook, and one run sends what is due for it, one
 * after the other. So a receiver has one connection at a time, however much happens. A delivery
 * is noted after the answer: after a crash in between it goes out once more, with the same id.
 */

/** After this a run makes room for other webhooks. The next one goes on. */
const RUN_MS = 30_000;

type Due = {
  url: string;
  secret: string;
  failures: number;
  event: string;
  attempts: number;
  body: string;
  /**
   * Whether the webhook still sees the task it tells of, also in the trash, as its account and within the restriction of
   * its token, or the entry is still there.
   */
  reached: boolean;
};

async function attempt(id: string, due: Due): Promise<Outcome> {
  let secret: string;
  try {
    secret = await decryptWebhookSecret(due.secret);
  } catch {
    // BETTER_AUTH_SECRET is another one than when the webhook was made.
    return { responseStatus: null, durationMs: 0, error: "secret" };
  }
  const headers = signatureHeaders(secret, id, due.body, new Date());
  const allowed = blockList(
    await getInstanceSetting("webhooks.allowed_networks"),
  );
  return send(due.url, headers, due.body, (address) =>
    isAllowedAddress(address, allowed),
  );
}

/** Sends the next message; false when nothing is due for this run. */
async function sendNext(webhookId: string, run: string): Promise<boolean> {
  const next = await query<{ id: string; account: string }>(
    "SELECT delivery AS id, account FROM app.next_webhook_delivery($1, $2)",
    [webhookId, run],
  );
  if (!next.rows[0]) return false;
  const { id, account } = next.rows[0];
  // As the account, so its rights decide once more. No transaction is open while sending.
  const found = await withActingAccount(accountActor(account), (client) =>
    client.query<Due>(
      `SELECT w.url, w.secret, w.failures, d.event, d.attempts, d.payload::text AS body,
              (d.payload #>> '{data,task,id}' IS NULL
                OR app.webhook_sees_task(w.id, (d.payload #>> '{data,task,id}')::uuid))
              AND (d.payload #>> '{data,entry,id}' IS NULL
                OR app.is_base_entry_kept((d.payload #>> '{data,entry,id}')::uuid)) AS reached
         FROM webhook_delivery d JOIN webhook w ON w.id = d.webhook_id
        WHERE d.id = $1 AND d.status = 'pending'`,
      [id],
    ),
  );
  const due = found.rows[0];
  if (!due) return false;
  if (!due.reached) {
    await withActingAccount(accountActor(account), (client) =>
      client.query(
        "UPDATE webhook_delivery SET status = 'canceled', payload = NULL WHERE id = $1 AND status = 'pending'",
        [id],
      ),
    );
    return true;
  }
  const { responseStatus, durationMs, error } = await attempt(id, due);
  await query("SELECT app.finish_webhook_attempt($1, $2, $3, $4, $5, $6)", [
    id,
    responseStatus,
    durationMs,
    error,
    due.event === TEST_EVENT ? null : retryDelay(due.attempts + 1),
    retryDelay(due.failures + 1),
  ]);
  return true;
}

export async function deliverWebhook(
  payload: unknown,
  _lastAttempt: boolean,
  stopping: () => boolean,
): Promise<void> {
  const { webhookId } = payload as { webhookId: string };
  const run = randomUUID();
  const end = Date.now() + RUN_MS;
  let done = false;
  try {
    while (await sendNext(webhookId, run)) {
      if (Date.now() > end || stopping()) break;
    }
    done = true;
  } finally {
    await query("SELECT app.end_webhook_run($1, $2, $3)", [
      webhookId,
      run,
      done,
    ]);
  }
}

/** Once an hour: the log ends after 30 days, and app.tend_webhooks puts right what was left. */
export async function tendWebhooks(): Promise<void> {
  await query(
    "DELETE FROM webhook_delivery WHERE created_at <= now() - interval '30 days'",
  );
  await query("SELECT app.tend_webhooks()");
}
