import { isIP } from "node:net";
import type { PoolClient } from "pg";
import { query } from "@/lib/db";

/**
 * Request limits outside Better Auth, counted in its table auth_rate_limit so that all app
 * processes share them. Keys end in a path that Better Auth never uses ("<ip>|/einladung/…").
 */

export type RateLimitRule = { window: number; max: number };
export type RateLimitResult = { allowed: boolean; retryAfter: number };

/** The bucket shared by every request without a trustworthy client address. */
export const NO_TRUSTED_IP = "no-trusted-ip";

/**
 * Same rule as Better Auth: X-Forwarded-For counts only with exactly one valid entry, since
 * earlier entries of a chain are spoofable. IPv6 addresses are grouped by their /64 network,
 * which one client usually controls as a whole.
 */
export function clientIp(headers: Headers): string {
  const entries = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length !== 1) return NO_TRUSTED_IP;
  const ip = entries[0]!.toLowerCase();
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return NO_TRUSTED_IP;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip)?.[1];
  if (mapped && isIP(mapped) === 4) return mapped;
  return ipv6Network64(ip);
}

function ipv6Network64(ip: string): string {
  const [head = "", tail] = ip.split("::");
  const groups = (part: string) => (part ? part.split(":") : []);
  // A trailing dotted IPv4 part stands for two groups.
  const width = (list: string[]) =>
    list.reduce((sum, group) => sum + (group.includes(".") ? 2 : 1), 0);
  const left = groups(head);
  const right = tail === undefined ? [] : groups(tail);
  const zeros = Array<string>(8 - width(left) - width(right)).fill("0");
  return [...left, ...zeros, ...right]
    .slice(0, 4)
    .map((group) => group.padStart(4, "0"))
    .join(":")
    .concat("::/64");
}

/**
 * Counts a request, or several at once as cost, in a fixed window and tells whether it stays within the rule. For these
 * keys last_request holds the start of the window; Better Auth prunes rows whose value is older
 * than its longest window, which is at least as long as any rule used here.
 */
export async function consumeRateLimit(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
  cost = 1,
  /** Counts in the transaction of this client instead of on a connection of its own. */
  client?: Pick<PoolClient, "query">,
): Promise<RateLimitResult> {
  const windowMs = rule.window * 1000;
  const statement = `INSERT INTO auth_rate_limit (key, count, last_request) VALUES ($1, $4, $2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN auth_rate_limit.last_request <= $2 - $3
                    THEN $4 ELSE auth_rate_limit.count + $4 END,
       last_request = CASE WHEN auth_rate_limit.last_request <= $2 - $3
                           THEN $2 ELSE auth_rate_limit.last_request END
     RETURNING count, last_request`;
  const values = [key, now, windowMs, cost];
  type Row = { count: number; last_request: string };
  const result = await (client
    ? client.query<Row>(statement, values)
    : query<Row>(statement, values));
  const row = result.rows[0]!;
  const start = Number(row.last_request);
  return {
    allowed: row.count <= rule.max,
    retryAfter: Math.max(1, Math.ceil((start + windowMs - now) / 1000)),
  };
}
