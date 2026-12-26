import { createHmac } from "node:crypto";
import { readAuthSecret } from "@/lib/auth/config";
import { errorFields, log } from "@/lib/log";
import { clientIp, NO_TRUSTED_IP } from ".";
import { consumeLimits, secondsUntil } from "./counting";
import { remember } from "./memory";

/**
 * Limits of attempts that may fail. An attempt is taken before it is checked and given back if it did
 * not fail, so that attempts at the same time stay within the limit too. Unlike the limits of
 * requests, an attempt that cannot be counted is not let through: the error reaches the caller.
 */

export const QUARTER_HOUR = 900;
export const HOUR = 3_600;

export type AttemptLimit = {
  /** Of the counter, also in the log. Must not name anything secret. */
  kind: string;
  who: string;
  capacity: number;
  windowSeconds: number;
};

export type Attempt = {
  /** Whole seconds until the next attempt, 0 if this one may go on. */
  refusedFor: number;
  /** Never throws. */
  giveBack: () => Promise<void>;
};

export const attemptKey = (kind: string, who: string) => `${kind}:${who}`;

/** All requests without a trustworthy address share ten times as much. */
export function addressLimit(
  kind: string,
  headers: Headers,
  capacity: number,
  windowSeconds: number,
): AttemptLimit {
  const who = clientIp(headers);
  return {
    kind,
    who,
    capacity: who === NO_TRUSTED_IP ? capacity * 10 : capacity,
    windowSeconds,
  };
}

/** Takes one out of every limit, or nothing if one of them is used up. `reached` is what the log says of that. */
export async function takeAttempt(
  limits: AttemptLimit[],
  reached = "attempt limit reached",
): Promise<Attempt> {
  const counters = (cost: number) =>
    limits.map(({ kind, who, capacity, windowSeconds }) => ({
      key: attemptKey(kind, who),
      capacity,
      windowSeconds,
      cost,
    }));
  const { allowed, available } = await consumeLimits(counters(1));
  if (!allowed) {
    const waits = limits.map((limit, index) =>
      secondsUntil(limit, available[index]!, 1),
    );
    limits.forEach((limit, index) => {
      if (waits[index]! > 0) report(limit, reached);
    });
    return {
      refusedFor: Math.max(1, Math.ceil(Math.max(...waits))),
      giveBack: async () => {},
    };
  }
  return {
    refusedFor: 0,
    giveBack: async () => {
      try {
        await consumeLimits(counters(-1));
      } catch (error) {
        // It fills up by itself.
        log("warn", "attempt not given back", errorFields(error));
      }
    },
  };
}

const reportedUntil = new Map<string, number>();

/** Once per window and process. The hash tells the same one apart from others and nothing else. */
function report(
  { kind, who, windowSeconds }: AttemptLimit,
  message: string,
): void {
  const key = attemptKey(kind, who);
  const now = performance.now();
  if ((reportedUntil.get(key) ?? 0) > now) return;
  remember(reportedUntil, key, now + windowSeconds * 1000);
  const id = createHmac("sha256", readAuthSecret())
    .update(`attempt-log:${key}`)
    .digest("hex")
    .slice(0, 12);
  log("warn", message, { limit: kind, id });
}
