import { createHash } from "node:crypto";
import {
  consumeRateLimit,
  type RateLimitResult,
  type RateLimitRule,
} from "@/lib/rate-limit";

/**
 * Password sign-in attempts per account across all client addresses, so that guessing from many
 * addresses is slowed as well. Every attempt counts, also against unknown addresses and also
 * successful ones, so that neither the answer nor the timing tells whether an account exists.
 * The window stays within the 15 minutes after which Better Auth prunes counters.
 */
export const ACCOUNT_SIGN_IN_RULE: RateLimitRule = { window: 900, max: 15 };

const KEY_SUFFIX = "/konto-anmeldung";

/** Only a hash of the address reaches the table. */
export function accountLimitKey(email: string): string {
  const normalized = email.trim().toLowerCase();
  return `${createHash("sha256").update(normalized).digest("hex")}|${KEY_SUFFIX}`;
}

export function consumeAccountSignIn(
  email: string,
  now?: number,
): Promise<RateLimitResult> {
  return consumeRateLimit(accountLimitKey(email), ACCOUNT_SIGN_IN_RULE, now);
}
