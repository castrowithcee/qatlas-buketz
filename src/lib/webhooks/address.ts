import { lookup as resolve } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";

/**
 * Where a webhook may lead. Only addresses of the public internet, so that nobody reaches the
 * network of the server through it, plus the networks the operator allows. What counts is the
 * address a connection is about to be made to, never the name, which can resolve to something else
 * each time.
 */

const family = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

function networks(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const subnet of subnets) {
    const [address, prefix] = subnet.split("/") as [string, string];
    list.addSubnet(address, Number(prefix), family(address));
  }
  return list;
}

const NOT_PUBLIC = networks([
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
const PUBLIC_IPV6 = networks(["2000::/3"]);

/** The networks of WEBHOOK_ALLOWED_NETWORKS, comma separated in CIDR notation. */
export function readAllowedNetworks(
  env: Record<string, string | undefined> = process.env,
): BlockList {
  const entries = (env.WEBHOOK_ALLOWED_NETWORKS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of entries) {
    const [, address = "", prefix] = /^([^/]+)\/(\d{1,3})$/.exec(entry) ?? [];
    const bits = { 0: -1, 4: 32, 6: 128 }[isIP(address)]!;
    if (Number(prefix ?? Infinity) > bits) {
      throw new Error(
        "Environment variable WEBHOOK_ALLOWED_NETWORKS must hold networks like 192.168.1.0/24",
      );
    }
  }
  return networks(entries);
}

export function isAllowedAddress(address: string, allowed: BlockList): boolean {
  if (!isIP(address)) return false;
  const kind = family(address);
  if (allowed.check(address, kind)) return true;
  if (kind === "ipv6" && !PUBLIC_IPV6.check(address, kind)) return false;
  return (
    !NOT_PUBLIC.check(address, kind) &&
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

/** Resolves a name to the allowed ones of its addresses. The connection goes to one of these. */
export const guardedLookup =
  (allowed: BlockList): LookupFunction =>
  (hostname, options, callback) =>
    resolve(hostname, { ...options, all: true }, (error, addresses) => {
      const usable = error
        ? []
        : addresses.filter(({ address }) => isAllowedAddress(address, allowed));
      const [first] = usable;
      if (!first) callback(new AddressError("No allowed address"), []);
      else if (options.all) callback(null, usable);
      else callback(null, first.address, first.family);
    });
