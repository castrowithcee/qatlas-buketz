/**
 * Calls with a token that wait for a free place among those at the same time. One line per token and process,
 * and only the first of it asks the database, so that waiting costs few queries. A place that another process
 * gives back is seen at the next try.
 */

export const PLACE_WAIT_MS = 10_000;
export const PLACE_TRY_MS = 100;
/** Per token and process. */
export const PLACE_WAITERS = 100;

type Waiter = { wake: () => void };
const lines = new Map<string, Set<Waiter>>();
const first = (line: Set<Waiter> | undefined): Waiter | undefined =>
  line?.values().next().value;

/** For whoever gives back a place in this process, so that the next one does not sleep on. */
export function placeFreed(key: string): void {
  first(lines.get(key))?.wake();
}

function nap(ms: number, signal: AbortSignal, waiter: Waiter): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    waiter.wake = done;
  });
}

/**
 * Repeats attempt until it tells that it is settled. Gives up when the time is up or the caller has gone, and
 * does not wait at all when the line is full. It holds nothing, so there is nothing to give back.
 */
export async function waitForPlace(
  key: string,
  signal: AbortSignal,
  attempt: () => Promise<boolean>,
): Promise<void> {
  const line = lines.get(key) ?? new Set<Waiter>();
  if (line.size >= PLACE_WAITERS) return;
  const waiter: Waiter = { wake: () => {} };
  lines.set(key, line.add(waiter));
  const until = performance.now() + PLACE_WAIT_MS;
  try {
    while (!signal.aborted) {
      const left = until - performance.now();
      if (left <= 0) return;
      const ms = first(line) === waiter ? Math.min(left, PLACE_TRY_MS) : left;
      await nap(ms, signal, waiter);
      if (!signal.aborted && first(line) === waiter && (await attempt()))
        return;
    }
  } finally {
    const leads = first(line) === waiter;
    line.delete(waiter);
    if (line.size === 0) lines.delete(key);
    else if (leads) first(line)!.wake();
  }
}
