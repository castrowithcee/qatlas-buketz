import type { Actor } from "@/lib/auth/actor";
import { listen } from "@/lib/db/listen";
import { getInstanceSetting } from "@/lib/instance-settings";
import { errorFields, log } from "@/lib/log";
import { listChanges, type Change } from "./index";

/**
 * The changes of a workspace as they happen. A stream holds no database connection: it sleeps
 * until a notification names its workspace or its account and then reads on from its position with
 * the rights the actor has at that moment.
 */

/** Longest silence of a stream, and how late an expired session or a missed wake-up is noticed. */
export const HEARTBEAT_MS = 20_000;
/** All streams together never take more connections of the pool than this. */
export const READS_AT_ONCE = 3;
const PAGE = 100;

export type StreamEvent =
  /** Everything up to seq is delivered or not visible to the actor. */
  | { type: "cursor"; seq: number }
  | { type: "change"; seq: number; change: Change }
  /** Entries after the position are gone. The stream goes on from seq, the data must be reloaded. */
  | { type: "expired"; seq: number }
  /**
   * The last event of a stream that must not be opened again as it was, after too_many_streams
   * only not at once.
   */
  | {
      type: "end";
      reason: "access_lost" | "unauthenticated" | "too_many_streams";
    };

const sleeping = new Map<string, Set<() => void>>();
let stopListening: (() => void) | undefined;
let shuttingDown = false;

function wakeAll(): void {
  for (const wakes of sleeping.values()) for (const wake of wakes) wake();
}

function shutDown(): void {
  shuttingDown = true;
  stopListening?.();
  // The server waits for open responses before it exits.
  wakeAll();
}

/** Calls wake for every notification that names one of the ids. Returns how to stop that. */
function subscribe(ids: string[], wake: () => void): () => void {
  if (!stopListening) {
    stopListening = listen("buketz_streams", {
      notify: (id) => sleeping.get(id)?.forEach((other) => other()),
      connect: wakeAll,
    });
    process.once("SIGTERM", shutDown);
    process.once("SIGINT", shutDown);
  }
  for (const id of ids) {
    const wakes = sleeping.get(id) ?? new Set();
    sleeping.set(id, wakes.add(wake));
  }
  return () => {
    for (const id of ids) {
      const wakes = sleeping.get(id);
      wakes?.delete(wake);
      if (wakes?.size === 0) sleeping.delete(id);
    }
  };
}

/** How many streams are open in this process, by token or by account for its sessions. */
const openStreams = new Map<string, number>();

let reading = 0;
const queued: (() => void)[] = [];

async function inTurn<T>(work: () => Promise<T>): Promise<T> {
  if (reading < READS_AT_ONCE) reading += 1;
  else await new Promise<void>((resolve) => queued.push(resolve));
  try {
    return await work();
  } finally {
    // Hands its place over, so the number stays the same.
    const next = queued.shift();
    if (next) next();
    else reading -= 1;
  }
}

/**
 * Follows the changes after a position, or from now on without one. authenticated is asked after
 * every read whether the credentials of the caller still count. The iterator yields what belongs to
 * one read; it must be returned and the signal aborted when nobody consumes it any more.
 */
export async function openChangeStream(
  actor: Actor,
  workspaceId: string,
  input: { after: number | null; authenticated: () => Promise<boolean> },
): Promise<
  | {
      status: "ok";
      follow: (signal: AbortSignal) => AsyncGenerator<StreamEvent[]>;
    }
  | { status: "not_found" }
> {
  const { after, authenticated } = input;
  const start = await listChanges(actor, workspaceId, { after, limit: 1 });
  if (start.status === "not_found") return start;
  // An expired position is reported by the first read of the stream.
  const from = start.status === "ok" && after === null ? start.seq : after;
  const limits = await getInstanceSetting("sync.stream_limits");
  return {
    status: "ok",
    follow: (signal) =>
      withinLimit(
        actor.tokenId ?? actor.accountId,
        actor.tokenId ? limits.token : limits.account,
        () => follow(actor, workspaceId, from, authenticated, signal),
      ),
  };
}

/** Takes the place with the first read, so that a stream nobody reads never holds one. */
async function* withinLimit(
  holder: string,
  limit: number,
  start: () => AsyncGenerator<StreamEvent[]>,
): AsyncGenerator<StreamEvent[]> {
  const others = openStreams.get(holder) ?? 0;
  if (others >= limit) {
    yield [{ type: "end", reason: "too_many_streams" }];
    return;
  }
  openStreams.set(holder, others + 1);
  try {
    yield* start();
  } finally {
    const left = openStreams.get(holder)! - 1;
    if (left > 0) openStreams.set(holder, left);
    else openStreams.delete(holder);
  }
}

async function* follow(
  actor: Actor,
  workspaceId: string,
  from: number | null,
  authenticated: () => Promise<boolean>,
  signal: AbortSignal,
): AsyncGenerator<StreamEvent[]> {
  // Null after an expired position: the next read starts over from the end of the sequence.
  let after = from;
  let due = true;
  let nextHeartbeat = 0;
  let resume = () => {};
  const wake = () => {
    due = true;
    resume();
  };
  const unsubscribe = subscribe(
    [workspaceId.toLowerCase(), actor.accountId],
    wake,
  );
  signal.addEventListener("abort", wake);
  try {
    for (;;) {
      if (!due) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, nextHeartbeat - Date.now());
          resume = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (signal.aborted || shuttingDown) return;
      due = false;
      const page = await inTurn(async () => {
        const result = await listChanges(actor, workspaceId, {
          after,
          limit: PAGE,
        });
        // Asked last, so that nothing recorded after signing out can pass.
        return (await authenticated()) ? result : null;
      });
      if (!page) {
        yield [{ type: "end", reason: "unauthenticated" }];
        return;
      }
      if (page.status === "not_found") {
        yield [{ type: "end", reason: "access_lost" }];
        return;
      }
      if (page.status === "expired") {
        after = null;
        due = true;
        continue;
      }
      const events: StreamEvent[] = page.items.map(({ seq, ...change }) => ({
        type: "change",
        seq,
        change,
      }));
      if (after === null) events.push({ type: "expired", seq: page.seq });
      else if (Date.now() >= nextHeartbeat) {
        events.push({ type: "cursor", seq: page.seq });
      }
      after = page.seq;
      // After losing the workspace only the next read tells that nothing else will come.
      if (page.hasMore || page.items.some((c) => c.kind === "access_lost")) {
        due = true;
      }
      if (events.length > 0) {
        nextHeartbeat = Date.now() + HEARTBEAT_MS;
        yield events;
      }
    }
  } catch (error) {
    // Without a readable database no right can be checked. The client comes back with its cursor.
    log("error", "change stream failed", errorFields(error));
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", wake);
  }
}
