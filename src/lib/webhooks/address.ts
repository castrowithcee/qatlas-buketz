import { lookup as resolve } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { z } from "zod";

/**
 * Where a webhook may lead. Only addresses of the public internet, so that nobody reaches the
 * network of the server through it, plus the networks the instance allows. What counts is the
 * address a connection is about to be made to, never the name, which can resolve to something else
 * each time.
 */

const family = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

/** For networks in CIDR notation that are known to be well formed. */
export function blockList(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const subnet of subnets) {
    const [address, prefix] = subnet.split("/") as [string, string];
    list.addSubnet(address, Number(prefix), family(address));
  }
  return list;
}

/** No setting opens these: the server itself, link local with the metadata services, multicast. */
const ALWAYS_BLOCKED = [
  "0.0.0.0/8",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "224.0.0.0/4",
  "::/128",
  "::1/128",
  "fe80::/10",
  "fd00:ec2::254/128",
  "ff00::/8",
];
// Also matches these IPv4 addresses when they are mapped into IPv6.
const BLOCKED = blockList(ALWAYS_BLOCKED);

const NOT_PUBLIC = blockList([
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "127.0.0.0/8",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "240.0.0.0/4",
  // Inside 2000::/3: special purposes, documentation, and 6to4, which carries an IPv4 address.
  "2001::/23",
  "2001:db8::/32",
  "2002::/16",
  "3fff::/20",
]);
// The only public range of IPv6. Everything else is refused, also IPv4 addresses mapped into IPv6.
const PUBLIC_IPV6 = blockList(["2000::/3"]);

export const MAX_ALLOWED_NETWORKS = 20;
/** The shortest prefixes that still hold every private range: 10.0.0.0/8 and fc00::/7. */
export const MIN_PREFIX = { ipv4: 8, ipv6: 7 };

export type NetworkProblem =
  "not_a_network" | "too_broad" | "always_blocked" | "mapped";

const groupsOf = (part: string) => (part ? part.split(":") : []);
// The URL parser writes IPv6 the usual way, without dotted notation.
const usualIpv6 = (address: string) =>
  new URL(`http://[${address}]`).hostname.slice(1, -1);

/** Clears the bits behind the prefix and writes the address the usual way. */
function networkAddress(address: string, prefix: number): string {
  const v4 = family(address) === "ipv4";
  const [width, separator, radix] = v4 ? [8, ".", 10] : [16, ":", 16];
  let parts: string[];
  if (v4) parts = address.split(".");
  else {
    const [head = "", tail] = usualIpv6(address).split("::");
    const before = groupsOf(head);
    const after = groupsOf(tail ?? "");
    const zeros = Array<string>(8 - before.length - after.length).fill("0");
    parts = tail === undefined ? before : [...before, ...zeros, ...after];
  }
  const masked = parts.map((part, index) => {
    const host = width - Math.min(width, Math.max(0, prefix - index * width));
    return ((parseInt(part, radix) >> host) << host).toString(radix);
  });
  const text = masked.join(separator);
  return v4 ? text : usualIpv6(text);
}

export function readNetwork(
  text: string,
): { network: string } | { problem: NetworkProblem } {
  const [, given = "", digits] = /^([0-9a-f.:]+)\/(\d{1,3})$/i.exec(text) ?? [];
  const prefix = Number(digits);
  if (!isIP(given) || prefix > (family(given) === "ipv4" ? 32 : 128)) {
    return { problem: "not_a_network" };
  }
  const kind = family(given);
  const address = networkAddress(given, prefix);
  // Wholly inside one that is blocked anyway, so allowing it would change nothing.
  const inside = ALWAYS_BLOCKED.some((blocked) => {
    const [start, length] = blocked.split("/") as [string, string];
    return (
      family(start) === kind &&
      prefix >= Number(length) &&
      blockList([blocked]).check(address, kind)
    );
  });
  if (inside) return { problem: "always_blocked" };
  if (prefix < MIN_PREFIX[kind]) return { problem: "too_broad" };
  // Such an IPv6 network would open IPv4 addresses as well.
  const network = `${address}/${prefix}`;
  if (
    kind === "ipv6" &&
    (/^::ffff:[^:]+:[^:]+$/.test(address) ||
      blockList([network]).check("::ffff:0:0", "ipv6"))
  ) {
    return { problem: "mapped" };
  }
  return { network };
}

/**
 * The networks the instance allows, one entry each. Empty entries are skipped, so that the index of
 * an issue is that of the line it was entered in.
 */
export const allowedNetworksSchema = z
  .array(z.string())
  .max(1000)
  .transform((entries, context) => {
    const found = new Set<string>();
    entries.forEach((entry, index) => {
      if (!entry.trim()) return;
      const read = readNetwork(entry.trim());
      if ("network" in read) found.add(read.network);
      else {
        context.addIssue({
          code: "custom",
          message: read.problem,
          path: [index],
        });
      }
    });
    if (found.size > MAX_ALLOWED_NETWORKS) {
      context.addIssue({ code: "custom", message: "too_many" });
    }
    return [...found];
  });

/** Whether an address lies in the public internet, whoever it belongs to. */
export function isPublicAddress(address: string): boolean {
  const kind = family(address);
  if (kind === "ipv6" && !PUBLIC_IPV6.check(address, kind)) return false;
  return !NOT_PUBLIC.check(address, kind);
}

export function isAllowedAddress(address: string, allowed: BlockList): boolean {
  if (!isIP(address)) return false;
  const kind = family(address);
  if (BLOCKED.check(address, kind)) return false;
  if (allowed.check(address, kind)) return true;
  return (
    isPublicAddress(address) &&
    // A server can carry its public address itself.
    !Object.values(networkInterfaces()).some((own) =>
      own?.some((entry) => entry.address === address),
    )
  );
}

/** The address a URL names itself, null when it names a host that has to be looked up. */
export function literalAddress(url: URL): string | null {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return host;
  return /(^|\.)localhost\.?$/.test(host) ? "127.0.0.1" : null;
}

export class AddressError extends Error {}

export type AddressCheck = (address: string) => boolean;

/** Resolves a name to the allowed ones of its addresses. The connection goes to one of these. */
export const guardedLookup =
  (allows: AddressCheck): LookupFunction =>
  (hostname, options, callback) =>
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      const usable = error
        ? []
        : addresses.filter(({ address }) => allows(address));
      const [first] = usable;
      if (!first) callback(new AddressError("No allowed address"), []);
      else if (options.all) callback(null, usable);
      else callback(null, first.address, first.family);
    });
