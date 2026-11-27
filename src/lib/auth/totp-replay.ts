import { createHmac, timingSafeEqual } from "node:crypto";
import { query } from "@/lib/db";

/**
 * A TOTP code counts once per account. Better Auth checks a code against a window of steps but
 * keeps no memory of an accepted one, so the matched step is claimed here, before Better Auth
 * verifies the code.
 */

export const TOTP_PERIOD = 30;
export const TOTP_DIGITS = 6;
/** Same tolerance as Better Auth: one step before and after the current one. */
const WINDOW = 1;

function hotp(secret: string, counter: number, digits: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac("sha1", secret).update(message).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 10 ** digits).padStart(digits, "0");
}

/** The step (counter) the code belongs to within the accepted window, or null. */
export function matchingTotpStep(
  secret: string,
  code: string,
  now: number = Date.now(),
  period: number = TOTP_PERIOD,
  digits: number = TOTP_DIGITS,
): number | null {
  const current = Math.floor(now / (period * 1000));
  let match: number | null = null;
  for (
    let step = Math.max(0, current - WINDOW);
    step <= current + WINDOW;
    step++
  ) {
    const expected = Buffer.from(hotp(secret, step, digits));
    const given = Buffer.from(code);
    if (given.length === expected.length && timingSafeEqual(given, expected)) {
      match = step;
    }
  }
  return match;
}

/** True for exactly one caller per step, even for concurrent requests. */
export async function claimTotpStep(
  userId: string,
  step: number,
): Promise<boolean> {
  const result = await query(
    `UPDATE auth_two_factor SET last_used_step = $2
      WHERE user_id = $1 AND (last_used_step IS NULL OR last_used_step < $2)`,
    [userId, step],
  );
  return result.rowCount === 1;
}

export async function readEncryptedTotpSecret(
  userId: string,
): Promise<string | undefined> {
  const result = await query<{ secret: string }>(
    "SELECT secret FROM auth_two_factor WHERE user_id = $1",
    [userId],
  );
  return result.rows.length === 1 ? result.rows[0]!.secret : undefined;
}
