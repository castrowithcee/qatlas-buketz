/** Which addresses and targets the fetcher may talk to. */
import { BlockList, isIP } from "node:net";
import { URL_MAX_LENGTH } from "@/lib/link-previews/protocol";
import { FetchError } from "./error";

const blockedV4 = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.31.196.0", 24],
  ["192.52.193.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["192.175.48.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved and broadcast
] as const) {
  blockedV4.addSubnet(network, prefix, "ipv4");
}

// IPv6 is the other way round: only global unicast, minus its special ranges. That leaves out
// ::, ::1, IPv4-mapped and -compatible, NAT64, ULA, link-local and multicast without listing them.
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [network, prefix] of [
  ["2001::", 23], // IETF assignments, including Teredo
  ["2001:db8::", 32],
  ["2002::", 16], // 6to4
  ["3fff::", 20],
] as const) {
  blockedV6.addSubnet(network, prefix, "ipv6");
}

export function isPublicAddress(address: string): boolean {
  switch (isIP(address)) {
    case 4:
      return !blockedV4.check(address, "ipv4");
    case 6:
      return (
        !address.includes("%") &&
        globalV6.check(address, "ipv6") &&
        !blockedV6.check(address, "ipv6")
      );
    default:
      return false;
  }
}

export type Target = {
  url: URL;
  /** Without the brackets of an IPv6 literal. */
  host: string;
  port: number;
  /** Named in the test exception: any address and port is allowed for it. */
  exempt: boolean;
};

/** The target of an address, with the rules that need no name resolution. */
export function parseTarget(
  input: string,
  exceptions: ReadonlySet<string>,
  base?: URL,
): Target {
  let url: URL;
  try {
    url = new URL(input, base);
  } catch {
    throw new FetchError("invalid-url");
  }
  if (
    url.href.length > URL_MAX_LENGTH ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== ""
  ) {
    throw new FetchError("invalid-url", url.hostname);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const exempt = exceptions.has(`${url.hostname}:${port}`);
  if (!exempt && port !== 80 && port !== 443) {
    throw new FetchError("blocked-address", url.hostname);
  }
  return { url, host, port, exempt };
}

/**
 * The test exception: a comma separated list of exact "host:port" targets. No networks and no
 * wildcards; anything else stops the start.
 */
export function parseExceptions(value: string | undefined): Set<string> {
  const entries = (value ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  for (const entry of entries) {
    if (!/^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\]):[1-9]\d{0,4}$/.test(entry)) {
      throw new Error("FETCHER_TEST_ALLOW takes exact host:port entries only");
    }
  }
  return new Set(entries);
}
