import { generateRequestDetails } from "web-push";
import { accountActor } from "@/lib/auth/actor";
import { query } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { log } from "@/lib/log";
import { blockList, isAllowedAddress } from "@/lib/webhooks/address";
import { send } from "@/lib/webhooks/send";
import { countBadge } from "../badge";
import {
  getNotification,
  getNotificationSettings,
  type ToldEvent,
} from "../index";
import { getQuietHours } from "../quiet-hours";
import { afterQuiet, quietUntil } from "../quiet-hours-rules";
import { judgeAnswer } from "./answer";
import { pushEndpoint } from "./devices";
import { PUSH_JOB } from "./job";
import { pushContact, readPushKey, type PushKey } from "./key";
import { DAY_S, pushLifetime, pushMessage } from "./message";

/**
 * Sending to phones, for the worker, one job per notification and device. What goes out is read right
 * before that as the account it is for, so whatever it lost in the meantime stays here. After a crash
 * between answer and note a message goes out once more and replaces itself on the device.
 */

type PushJob = {
  notificationId: string;
  deviceId: string;
  /** What happened since the last message. */
  events: ToldEvent[];
  /** When the last of it happened. */
  at: string;
  /** Attempts so far. */
  tries?: number;
};
type Target = {
  accountId: string;
  /** Null, like the keys, when the device cannot be reached any more. */
  endpoint: string | null;
  p256dh: string;
  auth: string;
};
type Signer = PushKey & { subject: string };

/** What this process signs with, or why it does not. */
function readSigner(): Signer | "missing" | "invalid" | "no contact" {
  const key = readPushKey();
  if (typeof key === "string") return key;
  const subject = pushContact();
  return subject ? { ...key, subject } : "no contact";
}

/** At the start of the worker: tells the database what is signed with, which ends devices of another key. */
export async function announcePushKey(): Promise<void> {
  const signer = readSigner();
  if (signer === "missing") {
    log("info", "no VAPID_PRIVATE_KEY, notifications on phones are off");
  } else if (signer === "invalid") {
    log(
      "error",
      "VAPID_PRIVATE_KEY is not a private key of 64 hex digits, notifications on phones are off",
    );
  } else if (signer === "no contact") {
    log(
      "error",
      "neither PUBLIC_URL with https nor MAIL_FROM names a contact, notifications on phones are off",
    );
  }
  await query("SELECT app.use_push_key($1)", [
    typeof signer === "string" ? null : signer.publicKey,
  ]);
}

/** The notification shows in the app instead. */
const giveUp = ({ notificationId, deviceId }: PushJob, gone = false) =>
  query("SELECT app.give_up_push($1, $2, $3)", [
    notificationId,
    deviceId,
    gone,
  ]);

/** Another event may have left a job in the meantime, which does the same. */
const sendLater = (job: PushJob, seconds: number) =>
  query(
    `INSERT INTO job (type, key, payload, run_at)
     VALUES ($1, $2, $3::jsonb, now() + make_interval(secs => $4))
     ON CONFLICT (type, key) WHERE status = 'queued' AND key IS NOT NULL DO NOTHING`,
    [
      PUSH_JOB,
      `${job.notificationId}:${job.deviceId}`,
      JSON.stringify(job),
      seconds,
    ],
  );

async function push(job: PushJob): Promise<unknown> {
  const signer = readSigner();
  if (typeof signer === "string") return giveUp(job);
  const allowed = await getInstanceSetting("push.allowed_networks");
  const { rows } = await query<Target>(
    `SELECT account_id AS "accountId", endpoint, p256dh, auth FROM app.push_target($1, $2)`,
    [job.notificationId, job.deviceId],
  );
  const target = rows[0];
  // Read or deleted.
  if (!target) return;
  const endpoint = target.endpoint && pushEndpoint(target.endpoint, allowed);
  if (!endpoint) return giveUp(job);

  const actor = accountActor(target.accountId);
  const wanted = await getNotificationSettings(actor, job.events);
  if (!wanted.some(({ onPhone }) => onPhone)) {
    return wanted.some(({ inApp }) => inApp) ? giveUp(job) : undefined;
  }
  const quiet = await getQuietHours(actor);
  const now = new Date();
  const until = quietUntil(quiet, quiet.timeZone, now);
  const badge = until ? 0 : await countBadge(actor);
  // Last, so that nothing lies between this and sending.
  const item = await getNotification(actor, job.notificationId);
  if (item?.readAt) return;
  // Without access it shows nowhere until that returns.
  if (!item) return giveUp(job);
  // What waited for the end of the quiet hours goes out like a new one, unless it is only worth telling for a short time.
  const at = new Date(job.at);
  const since =
    pushLifetime(item) < DAY_S
      ? at
      : afterQuiet(quiet, quiet.timeZone, at, now);
  const age = Math.max(0, Date.now() - since.getTime()) / 1000;
  const lifetime = Math.floor(pushLifetime(item) - age);
  if (lifetime <= 0) return giveUp(job);
  if (until) {
    return sendLater(job, Math.ceil((until.getTime() - now.getTime()) / 1000));
  }

  const message = {
    ...pushMessage(item, item.apiToken ? quiet.timeZone : undefined),
    badge,
  };
  const { headers, body } = generateRequestDetails(
    { endpoint, keys: target },
    JSON.stringify(message),
    {
      vapidDetails: signer,
      TTL: lifetime,
      // At most 32 characters. Replaces what the service still holds for the device.
      topic: message.id.replaceAll("-", ""),
    },
  );
  const outcome = await send(
    endpoint,
    {
      "user-agent": "QatlasOne-Push/1",
      ...Object.fromEntries(
        Object.entries(headers).map(([name, value]) => [
          name.toLowerCase(),
          String(value),
        ]),
      ),
    },
    body,
    (address) => isAllowedAddress(address, blockList(allowed)),
  );
  const verdict = judgeAnswer(outcome, job.tries ?? 0);
  if (verdict === "delivered") {
    if (item.chat) await query("SELECT app.note_chat_push($1)", [item.id]);
    return;
  }
  if (typeof verdict === "object") {
    return sendLater({ ...job, tries: (job.tries ?? 0) + 1 }, verdict.retryIn);
  }
  if (verdict === "failed") {
    log("warn", "push message given up", {
      status: outcome.responseStatus,
      reason: outcome.error,
    });
  }
  return giveUp(job, verdict === "gone");
}

export async function deliverPush(
  payload: unknown,
  lastAttempt: boolean,
): Promise<void> {
  const job = payload as PushJob;
  try {
    await push(job);
  } catch (error) {
    if (lastAttempt) await giveUp(job);
    throw error;
  }
}
