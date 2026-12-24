import { createECDH } from "node:crypto";

/**
 * The key pair of the instance for Web Push (VAPID). The one secret is the private key as 64 hex
 * digits, the public key follows from it.
 */

/** Both as base64url without padding, the way browsers and web-push take them. */
export type PushKey = { publicKey: string; privateKey: string };

type Env = Record<string, string | undefined>;

/** "missing" and "invalid": the instance works without notifications on phones. */
export function readPushKey(
  env: Env = process.env,
): PushKey | "missing" | "invalid" {
  const hex = env.VAPID_PRIVATE_KEY?.trim();
  if (!hex) return "missing";
  if (!/^[0-9a-f]{64}$/i.test(hex)) return "invalid";
  const curve = createECDH("prime256v1");
  try {
    curve.setPrivateKey(hex, "hex");
  } catch {
    // Zero, or beyond the order of the curve.
    return "invalid";
  }
  return {
    publicKey: curve.getPublicKey("base64url"),
    privateKey: Buffer.from(hex, "hex").toString("base64url"),
  };
}

/**
 * Whom a push service can turn to: the address of the instance or, as it takes only https, that of
 * its mails. Null without either.
 */
export function pushContact(env: Env = process.env): string | null {
  const url = URL.parse(env.PUBLIC_URL ?? "");
  if (url?.protocol === "https:") return url.origin;
  const from = env.MAIL_FROM ?? "";
  const address = (/<([^<>]*)>\s*$/.exec(from)?.[1] ?? from).trim();
  return /^[^\s@]+@[^\s@]+$/.test(address) ? `mailto:${address}` : null;
}
