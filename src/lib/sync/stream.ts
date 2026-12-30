import type { Actor } from "@/lib/auth/actor";
import { listen } from "@/lib/db/listen";
import { getInstanceSetting } from "@/lib/instance-settings";
import { errorFields, log } from "@/lib/log";
import { followChat, type ChatEvent } from "./chat";
import { listChanges, type Change } from "./index";

/**
 * The changes of a workspace as they happen, and what is written in its chat. A stream holds no
 * database connection: it sleeps until a notification names its workspace, its account or one of
 * its channels and then reads on from its position with the rights the actor has at that moment.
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
  /** Counts in the sequence of its channel and says nothing about the position in the changes. */
  | ChatEvent
  /**
   * The last event of a stream that must not be opened again as it was, after too_many_streams
   * only not at once.
   */
  | {
      type: "end";
      reason: "access_lost" | "unauthenticated" | "too_many_streams";
    };

type Sleeper = {
  wake: () => void;
  /**
   * Something happened in a channel of the chat, for whoever sleeps for an agent in the inbox it has in a workspace. Null
   * after notifications may have been lost.
   */
  chat: (id: string | null) => void;
  /** The account has read in the channel, or in this thread of it. */
  chatRead: (channelId: string, threadId?: string) => void;
  /** An agent of the account or in its workspaces has called. */
  chatAgent: (agentId: string) => void;
};

const sleeping = new Map<string, Set<Sleeper>>();
let stopListening: (() => void) | undefined;
let shuttingDown = false;
/** Where the database tells of the chat: the ids of the workspace and the channel, or of an agent and the workspace. */
const CHAT = "buketz_chat";
/** Where it tells that somebody has read there: the ids of the account, the channel and maybe the thread. */
const CHAT_READS = "buketz_chat_reads";
/** Where it tells that an agent has called: the ids of its account or of a workspace, and that of the agent. */
const CHAT_AGENTS = "buketz_chat_agents";

function wakeAll(): void {
  for (const sleepers of sleeping.values()) {
    for (const sleeper of sleepers) {
      sleeper.chat(null);
      sleeper.wake();
    }
  }
}

function shutDown(): void {
  shuttingDown = true;
  stopListening?.();
  // The server waits for open responses before it exits.
  wakeAll();
}

/** The server waits for open responses before it exits. */
export const isShuttingDown = () => shuttingDown;

/** Tells the sleeper of every notification that names one of the ids. Returns how to stop that. */
export function subscribe(ids: string[], sleeper: Sleeper): () => void {
  if (!stopListening) {
    stopListening = listen(["buketz_streams", CHAT, CHAT_READS, CHAT_AGENTS], {
      notify: (payload, channel) => {
        const [id, about, threadId] = payload.split(" ");
        sleeping.get(id!)?.forEach((other) => {
          if (channel === CHAT) other.chat(about!);
          else if (channel === CHAT_READS) {
            other.chatRead(about!, threadId);
          } else if (channel === CHAT_AGENTS) other.chatAgent(about!);
          else other.wake();
        });
      },
      connect: wakeAll,
    });
    process.once("SIGTERM", shutDown);
    process.once("SIGINT", shutDown);
  }
  for (const id of ids) {
    const sleepers = sleeping.get(id) ?? new Set();
    sleeping.set(id, sleepers.add(sleeper));
  }
  return () => {
    for (const id of ids) {
      const sleepers = sleeping.get(id);
      sleepers?.delete(sleeper);
      if (sleepers?.size === 0) sleeping.delete(id);
    }
  };
}

/** How many streams are open in this process, by token or by account for its sessions. */
const openStreams = new Map<string, number>();

let reading = 0;
const queued: { start: () => void; isFirst: () => boolean }[] = [];

/** Whoever isFirst when a place gets free goes before the others. */
export async function inTurn<T>(
  isFirst: () => boolean,
  work: () => Promise<T>,
): Promise<T> {
  if (reading < READS_AT_ONCE) reading += 1;
  else {
    await new Promise<void>((start) => queued.push({ start, isFirst }));
  }
  try {
    return await work();
  } finally {
    // Hands its place over, so the number stays the same.
    const first = queued.findIndex((other) => other.isFirst());
    const [next] = queued.splice(Math.max(first, 0), 1);
    if (next) next.start();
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
  // The events of the chat are for a person alone.
  const chat =
    actor.tokenId === undefined
      ? followChat(actor, workspaceId, HEARTBEAT_MS)
      : null;
  const readsChanges = () => due || Date.now() >= nextHeartbeat;
  const unsubscribe = subscribe([workspaceId.toLowerCase(), actor.accountId], {
    wake,
    chat: (channelId) => {
      if (channelId === null) chat?.missed();
      else if (chat?.tell(channelId)) resume();
    },
    chatRead(channelId, threadId) {
      if (chat?.tellRead(channelId, threadId)) resume();
    },
    chatAgent(agentId) {
      chat?.tellAgent(agentId);
      resume();
    },
  });
  signal.addEventListener("abort", wake);
  try {
    for (;;) {
      if (!readsChanges() && !chat?.isDue()) {
        const next = Math.min(nextHeartbeat, chat?.nextLook() ?? Infinity);
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, next - Date.now());
          resume = () => {
            clearTimeout(timer);
            resolve();
          };
        });
      }
      if (signal.aborted || shuttingDown) return;
      // Changes go first: a busy chat must not hold up those of others.
      const read = await inTurn(readsChanges, async () => {
        let page = null;
        // Not for a message alone.
        if (readsChanges()) {
          due = false;
          page = await listChanges(actor, workspaceId, { after, limit: PAGE });
        }
        const said =
          chat && (page === null || page.status === "ok")
            ? await chat.read(page?.items ?? [])
            : [];
        // Asked last, so that nothing recorded after signing out can pass.
        return (await authenticated()) ? { page, said } : null;
      });
      if (!read) {
        yield [{ type: "end", reason: "unauthenticated" }];
        return;
      }
      const { page, said } = read;
      // These leave the heartbeat alone: with it the stream looks for changes it was not told of.
      if (!page) {
        if (said.length > 0) yield said;
        continue;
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
      if (events.length > 0) nextHeartbeat = Date.now() + HEARTBEAT_MS;
      // After the changes, which may tell of the channel.
      if (events.length + said.length > 0) yield [...events, ...said];
    }
  } catch (error) {
    // Without a readable database no right can be checked. The client comes back with its cursor.
    log("error", "change stream failed", errorFields(error));
  } finally {
    unsubscribe();
    signal.removeEventListener("abort", wake);
  }
}
