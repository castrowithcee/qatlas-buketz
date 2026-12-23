import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getSessionCookie } from "better-auth/cookies";
import { COOKIE_PREFIX, readAuthSecret } from "./config";

/**
 * Stands for the session a request names, null without a cookie that this app has signed. Asks no
 * database, so it does not tell whether the session is still valid.
 */
export function signedSessionHash(headers: Headers): string | null {
  const cookie = getSessionCookie(headers, { cookiePrefix: COOKIE_PREFIX });
  const end = cookie?.lastIndexOf(".") ?? -1;
  if (!cookie || end < 1) return null;
  const token = cookie.slice(0, end);
  const given = Buffer.from(cookie.slice(end + 1), "base64");
  const expected = createHmac("sha256", readAuthSecret())
    .update(token)
    .digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return null;
  }
  return createHash("sha256").update(token).digest("hex");
}
