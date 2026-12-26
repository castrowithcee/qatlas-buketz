import type { Asked } from "./judge";

/** Nobody waits longer than this for a service. */
const WAIT_MS = 2_000;
/** So long an answer holds, however many people ask. */
const KEEP_MS = 10_000;
/** So long the last answer stands in for one that takes too long. */
const STAND_IN_MS = 60_000;

type Options<T> = {
  waitMs?: number;
  /** For answers that hold longer than usual. */
  keepMs?: (value: T) => number | undefined;
};

/**
 * Asks a service on demand, at most once at a time: one that hangs, such as a file system whose
 * server is away, must not collect a waiting call for everybody who looks. Whoever asks gets an
 * answer in time, late when there is none. check has a time limit of its own and does not throw.
 */
export function watch<T>(
  check: () => Promise<T>,
  late: T,
  { waitMs = WAIT_MS, keepMs }: Options<T> = {},
): () => Promise<Asked<T>> {
  let running: Promise<void> | undefined;
  let last: Asked<T> | undefined;
  const age = () => (last ? Date.now() - last.at.getTime() : Infinity);
  return async () => {
    if (last && age() < (keepMs?.(last.value) ?? KEEP_MS)) return last;
    running ??= check()
      .then((value) => {
        last = { value, at: new Date() };
      })
      .finally(() => {
        running = undefined;
      });
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      running,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, waitMs);
      }),
    ]);
    clearTimeout(timer);
    return last && age() < STAND_IN_MS ? last : { value: late, at: new Date() };
  };
}
