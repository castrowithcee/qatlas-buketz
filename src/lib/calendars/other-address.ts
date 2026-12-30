import { createHmac, hkdfSync } from "node:crypto";
import { sealer } from "@/lib/api/seal";
import { readAuthSecret } from "@/lib/auth/config";
import { URL_MAX_LENGTH } from "@/lib/link-previews/protocol";

/**
 * The address of a calendar of others, often a secret by itself: never log it, never put any part of it into an error or
 * a job. The database has it sealed, and to find it as a hash with a secret of the server.
 */

const addressSealer = sealer("other calendar");
let hashKey: Buffer | undefined;

/** Null for what is never fetched: only https, without a name and password, on the usual port. */
export function normalizeCalendarAddress(input: string): string | null {
  const url = URL.parse(input.trim().replace(/^webcals?:\/\//i, "https://"));
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.href.length > URL_MAX_LENGTH
  ) {
    return null;
  }
  url.hash = "";
  return url.href;
}

export function hashCalendarAddress(address: string): string {
  hashKey ??= Buffer.from(
    hkdfSync("sha256", readAuthSecret(), "", "other calendar hash", 32),
  );
  return createHmac("sha256", hashKey).update(address).digest("hex");
}

export const sealCalendarAddress = (address: string, hash: string) =>
  addressSealer.seal(address, hash);
/** Null if the secret of the server has changed since. */
export const unsealCalendarAddress = (sealed: Buffer, hash: string) =>
  addressSealer.unseal(sealed, hash);
