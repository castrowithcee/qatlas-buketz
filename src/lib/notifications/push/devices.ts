import { ECDH } from "node:crypto";
import type { Actor } from "@/lib/auth/actor";
import { query, withActingAccount } from "@/lib/db";
import { getInstanceSetting } from "@/lib/instance-settings";
import { instant } from "@/lib/tasks/sql";
import {
  blockList,
  isAllowedAddress,
  literalAddress,
} from "@/lib/webhooks/address";
import { normalizeWebhookUrl } from "@/lib/webhooks/rules";
import { PUSH_DEVICE_NAME_MAX_LENGTH } from "../rules";
import { readPushKey } from "./key";

/**
 * The browsers on which an account gets notifications. Each belongs to the session in which the person
 * signed it up and goes with that. A token never gets here. Endpoint and keys of a device go in and
 * never out again.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PushDevice = { id: string; name: string; createdAt: string };

/** What PushSubscription.toJSON() of a browser returns, and the key it was made with. */
export type PushSubscription = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  publicKey: string;
};

/**
 * The key browsers sign up with, null when the instance sends nothing to phones: without a key, with
 * an invalid one, and as long as the worker does not use the same.
 */
export async function pushPublicKey(): Promise<string | null> {
  const key = readPushKey();
  if (typeof key === "string") return null;
  const { rows } = await query("SELECT 1 FROM push_key WHERE public_key = $1", [
    key.publicKey,
  ]);
  return rows.length > 0 ? key.publicKey : null;
}

/** The address of a push service in its normal form, null unless it is https and may be reached. */
export function pushEndpoint(
  raw: string,
  allowed: readonly string[],
): string | null {
  const endpoint = normalizeWebhookUrl(raw);
  if (!endpoint?.startsWith("https:")) return null;
  // Names are judged when something is sent, by what they resolve to then.
  const address = literalAddress(new URL(endpoint));
  return address === null || isAllowedAddress(address, blockList(allowed))
    ? endpoint
    : null;
}

function areKeys({ p256dh, auth }: PushSubscription["keys"]): boolean {
  const point = Buffer.from(p256dh, "base64url");
  if (point.length !== 65 || Buffer.from(auth, "base64url").length !== 16) {
    return false;
  }
  try {
    ECDH.convertKey(point, "prime256v1");
    return true;
  } catch {
    return false;
  }
}

const SYSTEMS: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android"],
  [/Windows/, "Windows"],
  [/Macintosh|Mac OS X/, "macOS"],
  [/CrOS/, "ChromeOS"],
  [/Linux/, "Linux"],
];
// Most name others as well, so the first one that matches holds.
const BROWSERS: [RegExp, string][] = [
  [/Edg(A|iOS)?\//, "Edge"],
  [/OPR\/|Opera/, "Opera"],
  [/SamsungBrowser\//, "Samsung Internet"],
  [/Firefox\/|FxiOS\//, "Firefox"],
  [/Chrome\/|CriOS\//, "Chrome"],
  [/Safari\//, "Safari"],
];

/** A name for the list of devices, such as "Chrome auf Android". */
export function pushDeviceName(userAgent: string | null): string {
  const find = (names: [RegExp, string][]) =>
    names.find(([pattern]) => pattern.test(userAgent ?? ""))?.[1];
  const browser = find(BROWSERS);
  const system = find(SYSTEMS);
  if (browser && system) return `${browser} auf ${system}`;
  return browser ?? system ?? "Unbekanntes Gerät";
}

export type SignUpPushDeviceResult =
  | { status: "signed_up"; device: PushDevice }
  | { status: "invalid"; field: "endpoint" | "keys" }
  /** The subscription was made with another key than pushPublicKey, or there is none. */
  | { status: "other_key" }
  /** The account has MAX_PUSH_DEVICES others. */
  | { status: "limit_reached" };

const COLUMNS = `d.id, d.name, ${instant("d.created_at")} AS "createdAt"`;

/** For the session of the person who asks. Takes the device over from whoever had it before. */
export async function signUpPushDevice(
  actor: Actor,
  sessionId: string,
  subscription: PushSubscription,
  name: string,
): Promise<SignUpPushDeviceResult> {
  const endpoint = pushEndpoint(
    subscription.endpoint,
    await getInstanceSetting("webhooks.allowed_networks"),
  );
  if (!endpoint) return { status: "invalid", field: "endpoint" };
  if (!areKeys(subscription.keys)) return { status: "invalid", field: "keys" };
  if (subscription.publicKey !== (await pushPublicKey())) {
    return { status: "other_key" };
  }
  return withActingAccount(actor, async (client) => {
    const { rows: made } = await client.query<{ id: string | null }>(
      "SELECT app.sign_up_push_device($1, $2, $3, $4, $5, $6) AS id",
      [
        sessionId,
        subscription.publicKey,
        endpoint,
        subscription.keys.p256dh,
        subscription.keys.auth,
        name.slice(0, PUSH_DEVICE_NAME_MAX_LENGTH),
      ],
    );
    if (!made[0]!.id) return { status: "limit_reached" };
    const { rows } = await client.query<PushDevice>(
      `SELECT ${COLUMNS} FROM push_device d WHERE d.id = $1`,
      [made[0]!.id],
    );
    return { status: "signed_up", device: rows[0]! };
  });
}

/** The devices of the actor, the oldest first. */
export function listPushDevices(actor: Actor): Promise<PushDevice[]> {
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<PushDevice>(
      `SELECT ${COLUMNS} FROM push_device d
         JOIN auth_session s ON s.id = d.session_id AND s.expires_at > now()
        WHERE d.account_id = $1
        ORDER BY d.created_at, d.id`,
      [actor.accountId],
    );
    return rows;
  });
}

/** False when the actor has no such device. */
export async function removePushDevice(
  actor: Actor,
  deviceId: string,
): Promise<boolean> {
  if (!UUID.test(deviceId)) return false;
  return withActingAccount(actor, async (client) => {
    const removed = await client.query(
      "DELETE FROM push_device WHERE id = $1 AND account_id = $2",
      [deviceId, actor.accountId],
    );
    return removed.rowCount === 1;
  });
}

/**
 * The id of the device of the actor with this endpoint, so that a browser can tell whether it is signed
 * up for the account that uses it now. Null for every other one, whoever has it.
 */
export async function findPushDevice(
  actor: Actor,
  endpoint: string,
): Promise<string | null> {
  const normal = normalizeWebhookUrl(endpoint);
  if (!normal) return null;
  return withActingAccount(actor, async (client) => {
    const { rows } = await client.query<{ id: string | null }>(
      "SELECT app.own_push_device($1) AS id",
      [normal],
    );
    return rows[0]!.id;
  });
}
