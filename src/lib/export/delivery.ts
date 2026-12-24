import { errorFields, log } from "@/lib/log";

/** How long nobody may take the next block. Less than what an idle snapshot stands. */
const STALL_MS = 60_000;
/** How long a delivery may take. An open snapshot keeps the database from cleaning up. */
const TOTAL_MS = 60 * 60_000;

/** Ends a delivery. The code reaches the log. */
export class ExportEnded extends Error {
  constructor(
    readonly code: "access_lost" | "aborted" | "stalled" | "too_long",
  ) {
    super(`The export ended early: ${code}`);
    this.name = "ExportEnded";
  }
}

export type Delivery = AsyncIterableIterator<Buffer> & {
  /** Frees everything. Without effect once it has ended. */
  return: () => Promise<IteratorResult<Buffer>>;
  /** From now on it may take this long. For a source whose next part keeps no snapshot open. */
  allow: (ms: number) => void;
};

/**
 * Hands out the blocks of source one by one, each only when it is asked for, and frees what the
 * source holds whatever happens: at its end, after an error, when the reader goes away or aborts,
 * when it takes no further block in time and when all of it takes too long. An end before the last
 * block is an error for the reader, never a shorter content.
 */
export function deliver(
  source: AsyncGenerator<Buffer>,
  {
    run,
    check,
    free,
    signal,
    stallMs = STALL_MS,
    totalMs = TOTAL_MS,
  }: {
    /** The context in which the source reads. */
    run: <T>(fn: () => Promise<T>) => Promise<T>;
    /** Throws when the block that was just read must not go out any more. */
    check: () => Promise<void>;
    free: () => Promise<void>;
    signal?: AbortSignal;
    stallMs?: number;
    totalMs?: number;
  },
): Delivery {
  let ended: { error?: unknown; freed: Promise<void> } | undefined;
  let stall: NodeJS.Timeout | undefined;
  const end = (error?: unknown) => {
    if (!ended) {
      clearTimeout(stall);
      clearTimeout(total);
      signal?.removeEventListener("abort", abort);
      ended = { error, freed: free() };
      if (error) log("warn", "export ended early", errorFields(error));
      // Waits for a block that is being read, which fails on what was just freed.
      void source.return(undefined).catch(() => {});
      ended.freed.catch(() => {});
    }
    return ended.freed;
  };
  const abort = () => void end(new ExportEnded("aborted"));
  let total: NodeJS.Timeout | undefined;
  const allow = (ms: number) => {
    if (ended) return;
    clearTimeout(total);
    total = setTimeout(() => void end(new ExportEnded("too_long")), ms);
  };
  const wait = () => {
    stall = setTimeout(() => void end(new ExportEnded("stalled")), stallMs);
  };
  const over = async (): Promise<IteratorResult<Buffer>> => {
    await ended!.freed;
    if (ended!.error) throw ended!.error;
    return { done: true, value: undefined };
  };

  allow(totalMs);
  wait();
  if (signal?.aborted) abort();
  else signal?.addEventListener("abort", abort, { once: true });
  return {
    allow,
    async next() {
      clearTimeout(stall);
      if (ended) return over();
      try {
        const block = await run(() => source.next());
        if (block.done) await end();
        else await check();
        if (!ended) {
          wait();
          return block;
        }
      } catch (error) {
        await end(error);
      }
      return over();
    },
    async return() {
      await end();
      return { done: true, value: undefined };
    },
    [Symbol.asyncIterator]() {
      return this;
    },
  };
}
