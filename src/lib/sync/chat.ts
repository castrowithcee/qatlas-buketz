import type { Actor } from "@/lib/auth/actor";
import {
  listChatHeads,
  listChatNews,
  listChatReadStates,
  listChatThreadsRead,
  listChatThreadStates,
  listRunningChatAgents,
  type ChatMessage,
  type ChatReadState,
  type OwnChatThreadState,
  type RunningChatAgent,
} from "@/lib/chat";
import type { Change } from "./index";

/**
 * The messages of the chat for one stream (./stream.ts). It knows how far every channel is told that
 * the account may read, so that only what happens there wakes the stream. What it sends is read with
 * the rights of that moment.
 */

export type ChatEvent =
  | {
      type: "chat";
      channelId: string;
      /** Everything up to here in the sequence of the channel is told. */
      seq: number;
      /**
       * Null in an open channel that the account is not in, and where messages have expired: only that something
       * happened there.
       */
      message: ChatMessage | null;
    }
  /** The same for a reply. Those not in the channel get only the event above, without a message. */
  | {
      type: "chat_reply";
      channelId: string;
      threadId: string;
      seq: number;
      message: ChatMessage;
    }
  /** The account itself has read there, maybe on another device. */
  | ({ type: "chat_read" } & ChatReadState)
  /**
   * How far it has read in a thread that it takes part in, after it has read there and after
   * something happened to a reply.
   */
  | ({ type: "chat_thread" } & OwnChatThreadState)
  /** An agent that the account can see in the chat runs, or goes on running. That it no longer does nobody tells. */
  | ({ type: "chat_agent" } & RunningChatAgent);

/** As much as one read holds in memory: a message can be long. */
const CHANNELS = 10;
const MESSAGES = 20;
/** So much longer than since the last look it looks back, for a read that was not committed then. */
const READ_MARGIN_MS = 10_000;
/** Between two looks at the agents that run, so that many of them cost a stream no more than a few. */
const AGENTS_EVERY_MS = 10_000;

/** lookAfterMs: how often it looks for itself for what nobody told of. */
export function followChat(
  actor: Actor,
  workspaceId: string,
  lookAfterMs: number,
) {
  /** Null for a channel that came later and of which nothing was told yet. */
  let told: Map<string, number | null> | undefined;
  /** Channels in which something has happened since they were read. */
  const waiting = new Set<string>();
  /** How far the account has read, as told, and where it has read since. */
  let toldRead = new Map<string, number | null>();
  const readIn = new Set<string>();
  /** The same for threads. Of what is told only as much is kept as a look can find again. */
  let toldThreads: Map<string, number> | undefined;
  const threads = new Set<string>();
  /** Agents that have called, whether the account can see them or not, and when to ask for them. */
  const agents = new Set<string>();
  let nextAgents = 0;
  let lastLook = Date.now();
  let nextLook = 0;
  /** The channels may be others than the known ones, until that was read. */
  let unsure = true;

  /** What happened before the first look is up to the client, see the contract of the stream. */
  async function look(): Promise<void> {
    unsure = true;
    // Before the read: missed() may ask for another one meanwhile.
    const now = Date.now();
    nextLook = now + lookAfterMs;
    const read = await listChatThreadsRead(
      actor,
      workspaceId,
      (now - lastLook + READ_MARGIN_MS) / 1000,
    );
    lastLook = now;
    const toldBefore = toldThreads;
    toldThreads = new Map();
    for (const { threadId, readPosition } of read) {
      const before = toldBefore?.get(threadId);
      if (toldBefore && before !== readPosition) threads.add(threadId);
      toldThreads.set(threadId, readPosition);
    }
    const heads = await listChatHeads(actor, workspaceId);
    const known = told;
    told = new Map(
      heads.map(({ channelId, seq }) => {
        const before = known ? (known.get(channelId) ?? null) : seq;
        if (before !== seq) waiting.add(channelId);
        return [channelId, before];
      }),
    );
    const readBefore = toldRead;
    toldRead = new Map(
      heads.map(({ channelId, readPosition }) => {
        const before = readBefore.get(channelId);
        // Whoever has just come into a channel hears of that as a change.
        if (typeof before !== "number" || readPosition === null) {
          return [channelId, readPosition];
        }
        if (before !== readPosition) readIn.add(channelId);
        return [channelId, before];
      }),
    );
    for (const channels of [waiting, readIn]) {
      for (const channelId of channels) {
        if (!told.has(channelId)) channels.delete(channelId);
      }
    }
    unsure = false;
  }

  function add(due: Set<string>, channelId: string, id = channelId): boolean {
    if (!unsure && !told?.has(channelId)) return false;
    due.add(id);
    return true;
  }

  async function readStates(): Promise<ChatEvent[]> {
    const events: ChatEvent[] = [];
    if (agents.size > 0 && Date.now() >= nextAgents) {
      const ids = [...agents];
      agents.clear();
      nextAgents = Date.now() + AGENTS_EVERY_MS;
      const running = await listRunningChatAgents(actor, workspaceId, ids);
      for (const agent of running)
        events.push({ type: "chat_agent", ...agent });
    }
    if (readIn.size > 0) {
      const channels = [...readIn];
      readIn.clear();
      const states = await listChatReadStates(actor, workspaceId, channels);
      for (const state of states) {
        toldRead.set(state.channelId, state.readPosition);
        events.push({ type: "chat_read", ...state });
      }
    }
    if (threads.size > 0) {
      const ids = [...threads];
      threads.clear();
      const states = await listChatThreadStates(actor, workspaceId, ids);
      for (const state of states) {
        toldThreads?.set(state.threadId, state.readPosition);
        events.push({ type: "chat_thread", ...state });
      }
    }
    return events;
  }

  return {
    /** Something happened in the channel. False when it does not concern the stream. */
    tell: (channelId: string) => add(waiting, channelId),
    /** The same when the account has read there, or in one of its threads. */
    tellRead: (channelId: string, threadId?: string) =>
      threadId ? add(threads, channelId, threadId) : add(readIn, channelId),
    /** An agent has called. One that was missed is told of with a later call, a minute on. */
    tellAgent: (agentId: string) => void agents.add(agentId),
    /** Something may have happened that nobody told of. */
    missed() {
      nextLook = 0;
    },
    isDue: () =>
      waiting.size > 0 ||
      readIn.size > 0 ||
      threads.size > 0 ||
      (agents.size > 0 && Date.now() >= nextAgents) ||
      Date.now() >= nextLook,
    nextLook: () =>
      agents.size > 0 ? Math.min(nextLook, nextAgents) : nextLook,
    /**
     * What is new, as much as one read takes. changes are those that go out together with it: a
     * channel they name is known before the client learns of it, so what follows is not lost.
     */
    async read(changes: Change[]): Promise<ChatEvent[]> {
      const isNew = changes.some(
        ({ type, id, kind }) =>
          type.startsWith("chat_channel") &&
          kind !== "access_lost" &&
          !told?.has(id),
      );
      if (isNew || Date.now() >= nextLook) await look();
      const channels = [...waiting].slice(0, CHANNELS);
      if (channels.length === 0) return readStates();
      // Before the read, so that what happens meanwhile counts again.
      for (const channelId of channels) waiting.delete(channelId);
      const found = await listChatNews(
        actor,
        workspaceId,
        channels.map((channelId) => ({
          channelId,
          after: told!.get(channelId) ?? null,
        })),
        MESSAGES,
      );
      // Whoever gets one of the others back hears of that as of a new one.
      for (const channelId of channels) told!.delete(channelId);
      const events: ChatEvent[] = [];
      for (const news of found) {
        const { channelId, seq, after, messages, hasMore } = news;
        told!.set(channelId, seq);
        if (hasMore) waiting.add(channelId);
        for (const message of messages ?? []) {
          const { seq, threadId } = message;
          if (threadId) {
            events.push({
              type: "chat_reply",
              channelId,
              threadId,
              seq,
              message,
            });
            // What is unread may be another number now.
            threads.add(threadId);
          } else events.push({ type: "chat", channelId, seq, message });
        }
        if (messages ? news.hasExpired : seq > after) {
          events.push({ type: "chat", channelId, seq, message: null });
        }
      }
      events.push(...(await readStates()));
      return events;
    },
  };
}
