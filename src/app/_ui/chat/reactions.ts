import {
  ChatError,
  type ChatApi,
  type ChatMessage,
  type ChatParticipant,
  type WrittenMessage,
} from "./api";
import { CHAT_REACTION_PEOPLE_SHOWN } from "@/lib/chat/rules";
import { asChatError } from "./chat-text";
import { createStore } from "./store";

/** By message and emoji, what the account asked for and the server has not answered yet. */
export type Wishes = ReadonlyMap<string, ReadonlyMap<string, boolean>>;

export const NO_WISHES: Wishes = new Map();

/**
 * Sets reactions, visible at once. For one message and emoji one request is on its way at a time, and the
 * last wish is the one that is sent after it, so that answers cannot overtake each other.
 */
export function createReactions(
  api: Pick<ChatApi, "react">,
  /** Takes the answer into all that shows the message. */
  onWritten: (channelId: string, message: WrittenMessage) => Promise<unknown>,
) {
  const store = createStore<Wishes>(NO_WISHES);
  const busy = new Set<string>();
  const wished = (messageId: string, emoji: string) =>
    store.snapshot().get(messageId)?.get(emoji);
  function wish(messageId: string, emoji: string, reacted: boolean | null) {
    const all = new Map(store.snapshot());
    const one = new Map(all.get(messageId));
    if (reacted === null) one.delete(emoji);
    else one.set(emoji, reacted);
    if (one.size > 0) all.set(messageId, one);
    else all.delete(messageId);
    store.set(all);
  }
  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    /** Null unless it failed, and then what is shown goes back to what the server has. */
    async set(
      channelId: string,
      messageId: string,
      emoji: string,
      reacted: boolean,
    ): Promise<ChatError | null> {
      wish(messageId, emoji, reacted);
      const key = `${messageId} ${emoji}`;
      if (busy.has(key)) return null;
      busy.add(key);
      try {
        let sent: boolean;
        do {
          sent = wished(messageId, emoji)!;
          const message = await api.react(channelId, messageId, emoji, sent);
          await onWritten(channelId, message);
        } while (wished(messageId, emoji) !== sent);
        return null;
      } catch (error) {
        return asChatError(error);
      } finally {
        busy.delete(key);
        wish(messageId, emoji, null);
      }
    },
  };
}

/** The message as it is once the server has done what was asked of it. */
export function withWishes(
  message: ChatMessage,
  wishes: Wishes,
  me: ChatParticipant,
): ChatMessage {
  const own = wishes.get(message.id);
  if (!own) return message;
  let reactions = message.reactions;
  for (const [emoji, reacted] of own) {
    const known = reactions.find((one) => one.emoji === emoji);
    if ((known?.reacted ?? false) === reacted) continue;
    if (!known) {
      reactions = [...reactions, { emoji, count: 1, reacted, people: [me] }];
      continue;
    }
    const others = known.people.filter(
      ({ id, agent }) => agent || id !== me.id,
    );
    const next = {
      emoji,
      reacted,
      count: known.count + (reacted ? 1 : -1),
      people:
        reacted && others.length < CHAT_REACTION_PEOPLE_SHOWN
          ? [...others, me]
          : others,
    };
    reactions = reactions.flatMap((one) =>
      one !== known ? [one] : next.count > 0 ? [next] : [],
    );
  }
  return { ...message, reactions };
}
