import { isMomentary } from "./api";

export const RETRY_MS = 1_000;
export const RETRY_MAX_MS = 30_000;

/**
 * Runs work, one at a time, until nothing is due any more. What fails for the moment is due again
 * after a growing pause, anything else is up to the work itself.
 */
export function createLoop(work: () => Promise<void>) {
  let due = false;
  let running = false;
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function run() {
    clearTimeout(timer);
    timer = undefined;
    if (running) return;
    running = true;
    while (due && !stopped) {
      due = false;
      try {
        await work();
        failures = 0;
      } catch (error) {
        if (!isMomentary(error) || stopped) continue;
        due = true;
        timer = setTimeout(
          run,
          Math.min(RETRY_MS * 2 ** failures++, RETRY_MAX_MS),
        );
        break;
      }
    }
    running = false;
  }

  return {
    /** At once, or together with everything else that asks within the time. */
    request(afterMs = 0) {
      due = true;
      if (afterMs === 0) void run();
      else if (!running) timer ??= setTimeout(run, afterMs);
    },
    isIdle: () => !due && !running,
    isRunning: () => running,
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
