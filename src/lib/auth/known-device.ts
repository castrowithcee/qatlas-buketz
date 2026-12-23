import { createHmac, randomBytes } from "node:crypto";
import { readAuthSecret } from "./config";

/**
 * What a browser keeps after a completed sign-in: for each account a random id of its own. It never
 * stands for the password or the second factor, it only counts failed attempts apart from those of
 * everybody else. Better Auth signs the cookie; the value names no address.
 */

export const DEVICE_COOKIE = "known_device";
/** Browsers keep no cookie longer than 400 days. Every sign-in extends it. */
export const DEVICE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;
const MAX_ACCOUNTS = 10;
const ENTRY = /^[\w-]{22}\.[\w-]{22}$/;

/** The checked value of the cookie, or what Better Auth gives for none or a wrong signature. */
type CookieValue = string | false | null | undefined;

const markOf = (email: string) =>
  createHmac("sha256", readAuthSecret())
    .update(`known-device:${email.trim().toLowerCase()}`)
    .digest("base64url")
    .slice(0, 22);

const entriesOf = (value: CookieValue) =>
  (value || "")
    .split("~")
    .filter((entry) => ENTRY.test(entry))
    .map((entry) => entry.split(".") as [mark: string, id: string]);

/** The id this browser has for the account, null if it is not known for it. */
export function knownDevice(value: CookieValue, email: string): string | null {
  const mark = markOf(email);
  return entriesOf(value).find(([known]) => known === mark)?.[1] ?? null;
}

/** The new value of the cookie. A fresh id starts with a full counter. */
export function rememberDevice(
  value: CookieValue,
  email: string,
  { fresh = false } = {},
): string {
  const mark = markOf(email);
  const id =
    (!fresh && knownDevice(value, email)) ||
    randomBytes(16).toString("base64url");
  const others = entriesOf(value).filter(([known]) => known !== mark);
  return [[mark, id], ...others]
    .slice(0, MAX_ACCOUNTS)
    .map((entry) => entry.join("."))
    .join("~");
}
