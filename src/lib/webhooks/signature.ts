import { createHmac, randomBytes } from "node:crypto";
import { symmetricDecrypt, symmetricEncrypt } from "better-auth/crypto";
import { readAuthSecret } from "@/lib/auth/config";

/**
 * Signatures after Standard Webhooks (https://www.standardwebhooks.com), so that receivers can
 * check them with an existing library: HMAC-SHA256 over id, time and body, with the version of the
 * method in front.
 */

const PREFIX = "whsec_";

/** Shown to the person exactly once; stored only encrypted and never logged. */
export const createWebhookSecret = () =>
  `${PREFIX}${randomBytes(32).toString("base64")}`;

/** As Better Auth keeps the TOTP secrets. */
export const encryptWebhookSecret = (secret: string): Promise<string> =>
  symmetricEncrypt({ key: readAuthSecret(), data: secret });
export const decryptWebhookSecret = (stored: string): Promise<string> =>
  symmetricDecrypt({ key: readAuthSecret(), data: stored });

/** The headers that name and sign a message. at is the time of this attempt. */
export function signatureHeaders(
  secret: string,
  id: string,
  body: string,
  at: Date,
): Record<string, string> {
  const timestamp = String(Math.floor(at.getTime() / 1000));
  const key = Buffer.from(secret.slice(PREFIX.length), "base64");
  const signature = createHmac("sha256", key)
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return {
    "webhook-id": id,
    "webhook-timestamp": timestamp,
    "webhook-signature": `v1,${signature}`,
  };
}
