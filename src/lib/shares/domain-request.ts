import { isIP } from "node:net";
import { readAuthEnv } from "@/lib/auth/config";
import { remember } from "@/lib/rate-limit/memory";
import { normalizeDomainName } from "./domain-name";
import { findDomain, type ServedDomain } from "./domain-serving";

/**
 * Whether a request came in through the domain of a teamspace. Whoever asks can write anything into
 * these headers: they only ever choose between the app and less than that.
 */

/** More than a chain of proxies writes. The rest is not looked at. */
const MAX_NAMES = 4;

/** Null for what can be no such domain: an IP address, a name without a dot or no name at all. */
function nameOf(host: string): string | null {
  // What a URL would read as something else than a host.
  if (/[\s/\\@?#]/.test(host) || !URL.canParse(`http://${host}`)) return null;
  const { hostname } = new URL(`http://${host}`);
  return !hostname.includes(".") || isIP(hostname) || hostname.startsWith("[")
    ? null
    : normalizeDomainName(hostname);
}

/** The names that a request came in under, besides the one of the instance. */
function namesOf(headers: Headers): string[] {
  const own = normalizeDomainName(readAuthEnv().publicUrl.hostname);
  const names = ["host", "x-forwarded-host"]
    .flatMap((name) => headers.get(name)?.split(",") ?? [])
    .map((host) => nameOf(host.trim()))
    .filter((name) => name !== null && name !== own);
  return [...new Set(names as string[])].slice(0, MAX_NAMES);
}

const KNOWN_MS = 5_000;
const MAX_KNOWN = 1_000;
const known = new Map<
  string,
  { found: Promise<ServedDomain | null>; until: number }
>();

/** An answer holds for a few seconds. The pages behind it ask anew, so that they end at once. */
function lookUp(name: string): Promise<ServedDomain | null> {
  const last = known.get(name);
  if (last && last.until > performance.now()) return last.found;
  const found = findDomain(name);
  const entry = { found, until: performance.now() + KNOWN_MS };
  remember(known, name, entry, MAX_KNOWN);
  found.catch(() => {
    if (known.get(name) === entry) known.delete(name);
  });
  return found;
}

/**
 * The domain that a request asks for. Null for the instance, and for every name that never was
 * confirmed as such a domain: there the app answers as under its own. A proxy may keep the host
 * apart, then the domain among the names counts. Throws when it cannot be told.
 */
export async function readRequestDomain(
  headers: Headers,
): Promise<ServedDomain | null> {
  const found = await Promise.all(namesOf(headers).map(lookUp));
  const [domain = null, ...others] = found.filter((it) => it !== null);
  // Two at once are none.
  return domain && others.length > 0 ? { ...domain, link: null } : domain;
}
