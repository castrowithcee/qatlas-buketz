import { isIP } from "node:net";
import { readAuthEnv } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import { remember } from "@/lib/rate-limit/memory";
import { normalizeDomainName } from "./domain-name";
import { getDomainLink, listDomainNames } from "./domain-serving";

/**
 * Whether a request came in through the domain of a teamspace. Whoever asks can write anything into
 * these headers: they only ever choose between the app and less than that.
 */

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
  return [...new Set(names as string[])];
}

const KNOWN_MS = 5_000;
let names: Set<string> | undefined;
let namesUntil = 0;
let loading: Promise<Set<string>> | undefined;

/**
 * All names at once, asked for once in a few seconds: anybody may ask under any name, and that must
 * cost nothing. Without an answer the last one holds, so that a second name of the instance does not
 * depend on it.
 */
async function knownNames(): Promise<Set<string>> {
  if (names && namesUntil > performance.now()) return names;
  loading ??= listDomainNames().finally(() => (loading = undefined));
  try {
    names = await loading;
  } catch (error) {
    if (!names) throw error;
    log("warn", "domains not read again", errorFields(error));
  }
  namesUntil = performance.now() + KNOWN_MS;
  return names;
}

/**
 * The domain that a request asks for, "" for several at once. Null for the instance, and for every
 * name that never was confirmed as such a domain: there the app answers as under its own. A proxy may
 * keep the host apart, then the domain among the names counts. Throws when it cannot be told.
 */
export async function readRequestDomain(
  headers: Headers,
): Promise<string | null> {
  const asked = namesOf(headers);
  if (asked.length === 0) return null;
  const known = await knownNames();
  const [domain = null, ...others] = asked.filter((name) => known.has(name));
  return others.length > 0 ? "" : domain;
}

const MAX_KNOWN = 1_000;
const links = new Map<
  string,
  { link: Promise<string | null>; until: number }
>();

/**
 * getDomainLink for what readRequestDomain found: an answer holds for a few seconds. The pages behind
 * it ask anew, so that they end at once.
 */
export function getKnownDomainLink(domain: string): Promise<string | null> {
  const last = links.get(domain);
  if (last && last.until > performance.now()) return last.link;
  const link = getDomainLink(domain);
  const entry = { link, until: performance.now() + KNOWN_MS };
  remember(links, domain, entry, MAX_KNOWN);
  link.catch(() => {
    if (links.get(domain) === entry) links.delete(domain);
  });
  return link;
}
