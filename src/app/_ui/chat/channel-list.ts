import { isConversationKind } from "@/lib/chat/rules";
import type { Connection } from "../follow-changes";
import {
  isStatus,
  type ChatApi,
  type ChatChannel,
  type ChatMessage,
  type ReadState,
} from "./api";
import { createLoop } from "./loop";
import { createStore } from "./store";
import { isWrittenBy } from "./who";

/** Changes close together make one request. */
const CHANGE_MS = 300;
/** Above that it costs less to read the whole list again. */
const MAX_SINGLE = 5;
/** So many direct conversations are listed, and so many more each time somebody asks. */
export const CONVERSATIONS = 15;

export type ChannelListState = {
  /** failed: nothing could be loaded yet, which it goes on trying. */
  status: "loading" | "ready" | "failed";
  connection: Connection;
  /**
   * Those the account is in, archived ones included, sorted by name. Left out are the hidden ones and
   * those of a place that nothing was written in yet.
   */
  channels: ChatChannel[];
  /** The direct conversations with the latest messages, the last one first. */
  conversations: ChatChannel[];
  hasMoreConversations: boolean;
  /** The same by id, and the open ones that are only looked at. */
  byId: ReadonlyMap<string, ChatChannel>;
  /** Of all that count, but not of archived and hidden ones, which nothing leads to. */
  unread: number;
};
/**
 * Whether the account is a guest of the workspace, which the list tells without another request:
 * everybody else is in the general channel and cannot leave it. Unknown until the list is there.
 */
export const isMember = ({ status, channels }: ChannelListState) =>
  status === "ready" && channels.some(({ general }) => general);

export const NO_CHANNELS: ChannelListState = {
  status: "loading",
  connection: "ok",
  channels: [],
  conversations: [],
  hasMoreConversations: false,
  byId: new Map(),
  unread: 0,
};

type Entry = {
  /** As the server told last. Its numbers are all of one moment. */
  told: ChatChannel;
  /** Positions of unread messages that came after that. */
  since: Set<number>;
  lastPosition: number;
  /** What was read here and is maybe still to be told. */
  readTo: number;
  /** Of a direct conversation: how much the number of the server for all of them has of it. */
  counted: number;
  shown: ChatChannel;
};

const isDirect = ({ kind }: ChatChannel) => isConversationKind(kind);
/** What a conversation adds to the number for all of them. */
const countedOf = ({ hidden, counts, unread }: ChatChannel) =>
  hidden || !counts ? 0 : (unread ?? 0);
/** By which it tells whether anything changed that counts. */
const stateOf = ({
  told,
  lastPosition,
}: Pick<Entry, "told" | "lastPosition">) =>
  [lastPosition, told.readPosition, told.hidden, told.counts].join();
const later = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "") > (b ?? "") ? a : b;

const byName = new Intl.Collator("de", { numeric: true });

/**
 * The channels of the account with what is unread. The server counts once, from there on the
 * messages of the stream are counted here, each by its position, so that none counts twice.
 * Of the direct conversations only the first ones are held. What is unread in the others is known
 * from the number for all of them, and whatever happens in one of them reads the first ones again.
 */
export function createChannelList(accountId: string, api: ChatApi) {
  const entries = new Map<string, Entry>();
  let sorted: Entry[] = [];
  const store = createStore(NO_CHANNELS);
  let { status, connection } = NO_CHANNELS;
  /** The channels to read again. */
  let isAllDue = false;
  /**
   * The direct conversations to list, whether they are to be read again, and what the server told of them. Of those
   * without a message since `until` there may be others than the ones held here.
   */
  let size = CONVERSATIONS;
  let areConversationsDue = false;
  let told = { hasMore: false, unread: 0, until: "" };
  const due = new Set<string>();
  /** Does what came while the list was on its way once more, as the list may be older. */
  const meanwhile: (() => void)[] = [];
  /** Open channels that somebody looks at, and how many do. */
  const watched = new Map<string, number>();

  function publish() {
    const channels = sorted
      .map(({ shown }) => shown)
      .filter(
        ({ joined, hidden, kind, lastPosition }) =>
          joined &&
          !hidden &&
          !isConversationKind(kind) &&
          !(kind === "place" && lastPosition === 0),
      );
    const direct = sorted.filter((entry) => isDirect(entry.told));
    const conversations = direct
      .map(({ shown }) => shown)
      .filter(
        ({ hidden, lastMessageAt }) =>
          !hidden && lastMessageAt && lastMessageAt >= told.until,
      )
      .sort((a, b) => b.lastMessageAt!.localeCompare(a.lastMessageAt!));
    // One of them was hidden.
    if (told.hasMore && conversations.length < size)
      readConversations(CHANGE_MS);
    store.set({
      status,
      connection,
      channels,
      conversations: conversations.slice(0, size),
      hasMoreConversations: told.hasMore || conversations.length > size,
      byId: new Map(sorted.map(({ shown }) => [shown.id, shown])),
      unread: channels.reduce(
        (sum, channel) => sum + (channel.archived ? 0 : countedOf(channel)),
        Math.max(
          0,
          direct.reduce(
            (sum, { shown, counted }) => sum + countedOf(shown) - counted,
            told.unread,
          ),
        ),
      ),
    });
  }

  function count(entry: Entry) {
    const { told, since, lastPosition, readTo } = entry;
    if (told.readPosition === null) {
      entry.shown = { ...told, lastPosition };
      return;
    }
    const readPosition = Math.max(told.readPosition, readTo);
    for (const position of since) {
      if (position <= Math.max(readPosition, told.lastPosition)) {
        since.delete(position);
      }
    }
    const before = readPosition >= told.lastPosition ? 0 : told.unread!;
    entry.shown = {
      ...told,
      lastPosition,
      readPosition,
      unread: before + since.size,
    };
  }

  /** Whether the numbers are at least as new as those that are known: each of them only grows. */
  const isCurrent = (
    { told }: Entry,
    state: { readPosition: number | null; lastPosition: number },
  ) =>
    state.lastPosition >= told.lastPosition &&
    (state.readPosition ?? 0) >= (told.readPosition ?? 0);

  function put(channel: ChatChannel) {
    const before = entries.get(channel.id);
    // Whoever has come back in begins anew.
    if (before && before.told.joined === channel.joined) {
      const { readPosition, lastPosition, unread, hidden } = before.told;
      const at = before.told.lastMessageAt;
      const isNewer = isCurrent(before, channel);
      before.told = isNewer
        ? { ...channel }
        : { ...channel, readPosition, lastPosition, unread };
      if (isDirect(channel)) {
        // It goes with the last message, and what tells of one conversation has no time.
        if (!isNewer) before.told.hidden = hidden;
        before.told.lastMessageAt = later(channel.lastMessageAt, at);
      }
      before.lastPosition = Math.max(before.lastPosition, channel.lastPosition);
      count(before);
      return;
    }
    entries.set(channel.id, {
      told: channel,
      since: new Set(),
      lastPosition: channel.lastPosition,
      readTo: 0,
      counted: isDirect(channel) ? countedOf(channel) : 0,
      shown: channel,
    });
  }

  function sort() {
    sorted = [...entries.values()].sort((a, b) =>
      byName.compare(a.told.name, b.told.name),
    );
  }

  /** False when nothing changed. */
  function add(channelId: string, message: ChatMessage): boolean {
    const entry = entries.get(channelId);
    if (!entry) {
      // Such as that of a place, which is not listed before something is written in it.
      refresh(channelId);
      return false;
    }
    const { position, author, deletedAt } = message;
    const isOther = !isWrittenBy(author, accountId);
    const isLater = position > entry.told.lastPosition;
    if (isDirect(entry.told) && position >= entry.lastPosition) {
      const { createdAt } = message;
      entry.told = {
        ...entry.told,
        lastMessageAt: later(createdAt, entry.told.lastMessageAt),
        // The next message brings it back.
        hidden: entry.told.hidden && !isLater,
      };
    }
    if (isLater && isOther && deletedAt === null) entry.since.add(position);
    else if (isLater) entry.since.delete(position);
    else if (
      isOther &&
      deletedAt !== null &&
      position > (entry.shown.readPosition ?? Infinity)
    ) {
      // It may have been counted, only the server knows.
      refresh(channelId);
    }
    entry.lastPosition = Math.max(entry.lastPosition, position);
    const before = entry.shown;
    count(entry);
    return (
      before.unread !== entry.shown.unread ||
      before.lastPosition !== entry.shown.lastPosition ||
      before.lastMessageAt !== entry.shown.lastMessageAt ||
      before.hidden !== entry.shown.hidden
    );
  }

  /** The same for how far the account has read. */
  function read(channelId: string, state: ReadState): boolean {
    const entry = entries.get(channelId);
    // Shown again on another device.
    if (!entry && state.hidden === false) refresh(channelId);
    // It may be a conversation further down, which is counted all the same.
    else if (!entry) readConversations(CHANGE_MS);
    if (!entry || !entry.told.joined || !isCurrent(entry, state)) return false;
    entry.told = { ...entry.told, ...state };
    entry.lastPosition = Math.max(entry.lastPosition, state.lastPosition);
    count(entry);
    return true;
  }

  /** False when it was not there. */
  function forget(channelId: string): boolean {
    told.unread -= entries.get(channelId)?.counted ?? 0;
    return entries.delete(channelId);
  }

  function readConversations(afterMs = 0) {
    areConversationsDue = true;
    loop.request(afterMs);
  }

  const loop = createLoop(async () => {
    const isAll = isAllDue || due.size > MAX_SINGLE;
    const withConversations = isAll || areConversationsDue;
    const single = new Set(isAll ? watched.keys() : due);
    const asked = new Map<string, string>();
    if (withConversations) {
      for (const id of watched.keys()) {
        const entry = entries.get(id);
        if (!entry || !isDirect(entry.told)) continue;
        single.add(id);
        asked.set(id, stateOf(entry));
      }
    }
    isAllDue = false;
    areConversationsDue = false;
    due.clear();
    try {
      const [channels, answer] = await Promise.all([
        isAll ? api.channels() : [],
        withConversations ? api.conversations(size) : null,
      ]);
      const all = [...channels, ...(answer?.conversations ?? [])];
      for (const { id } of all) single.delete(id);
      const others = await Promise.all(
        [...single].map((id) =>
          api.channel(id).catch((error: unknown) => {
            if (isStatus(error, 404)) return id;
            throw error;
          }),
        ),
      );
      const listed = new Set(all.map(({ id }) => id));
      for (const [id, entry] of entries) {
        if (listed.has(id)) continue;
        // Where it stood in the list is known only from there.
        if (isDirect(entry.told) ? answer && !watched.has(id) : isAll) {
          entries.delete(id);
        }
      }
      if (answer) {
        const { conversations, hasMore, unread } = answer;
        const last = conversations.at(-1)?.lastMessageAt;
        told = { hasMore, unread, until: (hasMore && last) || "" };
      }
      for (const other of [...all, ...others]) {
        if (typeof other === "string") {
          if (answer) entries.delete(other);
          else forget(other);
        } else if (isDirect(other) && !answer && !entries.has(other.id)) {
          // Whether it is one of the first, and what of it was counted already, only the server knows.
          readConversations();
        } else if (other.joined || watched.has(other.id)) {
          put(other);
          if (answer && isDirect(other)) {
            entries.get(other.id)!.counted = countedOf(other);
            // It was read after the number for all of them, which may not have in it what changed since.
            const before = listed.has(other.id) ? null : asked.get(other.id);
            const now = stateOf({
              told: other,
              lastPosition: other.lastPosition,
            });
            if (before && before !== now) readConversations(CHANGE_MS);
          }
        } else entries.delete(other.id);
      }
      for (const again of meanwhile) again();
      if (isAll) status = "ready";
      sort();
      publish();
    } catch (error) {
      if (isAll) isAllDue = true;
      else for (const id of single) due.add(id);
      areConversationsDue ||= withConversations;
      if (status === "loading") {
        status = "failed";
        publish();
      }
      throw error;
    } finally {
      meanwhile.length = 0;
    }
  });

  function refresh(channelId: string) {
    due.add(channelId);
    loop.request(CHANGE_MS);
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    refresh,
    /** Everything again, as something may have passed unnoticed. */
    reload() {
      isAllDue = true;
      loop.request();
    },
    connection(now: Connection) {
      connection = now;
      publish();
    },
    said(channelId: string, message: ChatMessage) {
      if (loop.isRunning()) meanwhile.push(() => add(channelId, message));
      if (add(channelId, message)) publish();
    },
    readState(channelId: string, state: ReadState) {
      if (loop.isRunning()) meanwhile.push(() => read(channelId, state));
      if (read(channelId, state)) publish();
    },
    /** Read here, before the server knows. Returns whether that is news. */
    readTo(channelId: string, position: number): boolean {
      const entry = entries.get(channelId);
      if (!entry || position <= (entry.shown.readPosition ?? Infinity)) {
        return false;
      }
      entry.readTo = position;
      count(entry);
      publish();
      return true;
    },
    /** The server did not take what was read here. */
    unread(channelId: string) {
      const entry = entries.get(channelId);
      if (entry) entry.readTo = 0;
      refresh(channelId);
    },
    /** As the server answered a change that was made here. */
    add(channel: ChatChannel) {
      put(channel);
      sort();
      publish();
    },
    /** Gone for this account, before the server says so. */
    drop(channelId: string) {
      if (!forget(channelId)) return;
      sort();
      publish();
    },
    moreConversations() {
      size += CONVERSATIONS;
      readConversations();
    },
    /** Keeps an open channel in byId that the account may not be in. Returns how to end that. */
    watch(channel: ChatChannel): () => void {
      const { id } = channel;
      watched.set(id, (watched.get(id) ?? 0) + 1);
      if (!entries.has(id)) {
        put(channel);
        sort();
        publish();
        // It may come from a page that was loaded long ago.
        refresh(id);
      }
      return () => {
        const left = watched.get(id)! - 1;
        if (left > 0) return void watched.set(id, left);
        watched.delete(id);
        if (entries.get(id)?.told.joined === false) {
          entries.delete(id);
          sort();
          publish();
        }
      };
    },
  };
}
