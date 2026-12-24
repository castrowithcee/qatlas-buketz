import type { Outcome } from "@/lib/webhooks/send";

/** Seconds until the next try, by how many there were. After the last one the message is given up. */
const RETRY_SECONDS = [30, 120, 600, 3600];

/** What the answer of a push service means for a message. gone: the device does not exist any more. */
export type PushVerdict = "delivered" | "gone" | "failed" | { retryIn: number };

const MAX_WAIT_S = 3600;

/** The seconds a Retry-After asks for, 0 without one that can be read. */
function requestedWait(retryAfter: string | undefined, now: number): number {
  if (!retryAfter) return 0;
  const seconds = /^\d+$/.test(retryAfter)
    ? Number(retryAfter)
    : (Date.parse(retryAfter) - now) / 1000;
  return Math.min(Math.max(0, Math.ceil(seconds) || 0), MAX_WAIT_S);
}

/** tries: how many attempts came before this one. */
export function judgeAnswer(
  { responseStatus: status, error, retryAfter }: Outcome,
  tries: number,
  now: number = Date.now(),
): PushVerdict {
  if (error === null) return "delivered";
  if (status === 404 || status === 410) return "gone";
  // Without a status nobody answered.
  if (status !== null && status !== 429 && status < 500) return "failed";
  const delay = RETRY_SECONDS[tries];
  return delay === undefined
    ? "failed"
    : { retryIn: Math.max(delay, requestedWait(retryAfter, now)) };
}
