import { isIP } from "node:net";
import { readAuthEnv } from "@/lib/auth/config";
import { remember } from "@/lib/rate-limit/memory";
import { normalizeDomainName } from "./domain-name";
import { getDomainLink } from "./domain-serving";

/**
 * Whether a request came in through the domain of a teamspace. Whoever asks can write anything into
 * these headers: they only ever choose between the app and less than that.
 */

/** Null for a name that only the app itself has: no name at all, an IP address or one without a dot. */
function domainOf(host: string): string | null {
  // What a URL would read as something else than a host.
  if (/[\s/\\@?#]/.test(host) || !URL.canParse(`http://${host}`)) return "";
  const { hostname } = new URL(`http://${host}`);
  const name = hostname.replace(/\.$/, "");
  return !name.includes(".") || isIP(name) || name.startsWith("[")
    ? null
    : name;
}

/**
 * The domain that a request asks for, null for the instance. Every name that is neither PUBLIC_URL nor
 * internal counts as such a domain, "" when it cannot be one or the headers name several. A proxy may
 * keep the host apart: then the domain of the two counts, which shows less than the app.
 */
export function readForeignHost(headers: Headers): string | null {
  const hosts = ["host", "x-forwarded-host"]
    .flatMap((name) => headers.get(name)?.split(",") ?? [])
    .map((host) => host.trim())
    .filter(Boolean);
  if (hosts.length === 0) return null;
  const own = readAuthEnv().publicUrl.hostname.replace(/\.$/, "");
  const [domain = null, ...others] = new Set(
    hosts.map(domainOf).filter((name) => name !== null && name !== own),
  );
  if (domain === null) return null;
  return others.length > 0 ? "" : (normalizeDomainName(domain) ?? "");
}

const KNOWN_MS = 5_000;
const MAX_KNOWN = 1_000;
const known = new Map<
  string,
  { link: Promise<string | null>; until: number }
>();

/**
 * getDomainLink for whoever asks with any name: an answer holds for a few seconds. The pages behind it
 * ask anew, so that they end at once.
 */
export function getKnownDomainLink(domain: string): Promise<string | null> {
  const last = known.get(domain);
  if (last && last.until > performance.now()) return last.link;
  const link = getDomainLink(domain);
  const entry = { link, until: performance.now() + KNOWN_MS };
  remember(known, domain, entry, MAX_KNOWN);
  link.catch(() => {
    if (known.get(domain) === entry) known.delete(domain);
  });
  return link;
}
