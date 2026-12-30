const FIRST_WAIT_MS = 1_000;
const LONGEST_WAIT_MS = 10_000;

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

/** Asks for the end of work of the worker until there is an answer other than null. Null after an abort. */
export async function pollUntil<T>(
  ask: () => Promise<T | null>,
  signal: AbortSignal,
): Promise<T | null> {
  for (let ms = FIRST_WAIT_MS; ; ms = Math.min(ms * 1.5, LONGEST_WAIT_MS)) {
    await pause(ms, signal);
    if (signal.aborted) return null;
    // Without an answer the work goes on all the same.
    const answer = await ask().catch(() => null);
    if (answer !== null) return answer;
  }
}
