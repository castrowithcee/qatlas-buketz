import type { Actor } from "@/lib/auth/actor";
import { listChatHeads, listChatNews, type ChatMessage } from "@/lib/chat";
import type { Change } from "./index";

/**
 * The messages of the chat for one stream (./stream.ts). It knows how far every channel is told that
 * the account may read, so that only what happens there wakes the stream. What it sends is read with
 * the rights of that moment.
 */

export type ChatEvent = {
  type: "chat";
  channelId: string;
  /** Everything up to here in the sequence of the channel is told. */
  seq: number;
  /** Null in an open channel that the account is not in: only that something happened there. */
  message: ChatMessage | null;
};

/** As much as one read holds in memory: a message can be long. */
const CHANNELS = 10;
const MESSAGES = 20;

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
  let nextLook = 0;
  /** The channels may be others than the known ones, until that was read. */
  let unsure = true;

  /** What happened before the first look is up to the client, see the contract of the stream. */
  async function look(): Promise<void> {
    unsure = true;
    // Before the read: missed() may ask for another one meanwhile.
    nextLook = Date.now() + lookAfterMs;
    const heads = await listChatHeads(actor, workspaceId);
    const known = told;
    told = new Map(
      heads.map(({ channelId, seq }) => {
        const before = known ? (known.get(channelId) ?? null) : seq;
        if (before !== seq) waiting.add(channelId);
        return [channelId, before];
      }),
    );
    for (const channelId of waiting) {
      if (!told.has(channelId)) waiting.delete(channelId);
    }
    unsure = false;
  }

  return {
    /** Something happened in the channel. False when it does not concern the stream. */
    tell(channelId: string): boolean {
      if (!unsure && !told?.has(channelId)) return false;
      waiting.add(channelId);
      return true;
    },
    /** Something may have happened that nobody told of. */
    missed() {
      nextLook = 0;
    },
    isDue: () => waiting.size > 0 || Date.now() >= nextLook,
    nextLook: () => nextLook,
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
      if (channels.length === 0) return [];
      // Before the read, so that what happens meanwhile counts again.
      for (const channelId of channels) waiting.delete(channelId);
      const news = await listChatNews(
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
      for (const { channelId, seq, after, messages, hasMore } of news) {
        told!.set(channelId, seq);
        if (hasMore) waiting.add(channelId);
        for (const message of messages ?? []) {
          events.push({ type: "chat", channelId, seq: message.seq, message });
        }
        if (!messages && seq > after) {
          events.push({ type: "chat", channelId, seq, message: null });
        }
      }
      return events;
    },
  };
}
