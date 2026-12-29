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

/** Changes close together make one request. */
const CHANGE_MS = 300;
/** Above that it costs less to read the whole list again. */
const MAX_SINGLE = 5;

export type ChannelListState = {
  /** failed: nothing could be loaded yet, which it goes on trying. */
  status: "loading" | "ready" | "failed";
  connection: Connection;
  /**
   * Those the account is in, archived ones included, sorted by name. Left out are the hidden ones and
   * those of a place that nothing was written in yet.
   */
  channels: ChatChannel[];
  /** The same by id, and the open ones that are only looked at. */
  byId: ReadonlyMap<string, ChatChannel>;
  /** Of all channels together, but not of archived ones, which nothing leads to. */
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
  shown: ChatChannel;
};

const byName = new Intl.Collator("de", { numeric: true });

/**
 * The channels of the account with what is unread. The server counts once, from there on the
 * messages of the stream are counted here, each by its position, so that none counts twice.
 */
export function createChannelList(accountId: string, api: ChatApi) {
  const entries = new Map<string, Entry>();
  let sorted: Entry[] = [];
  const store = createStore(NO_CHANNELS);
  let { status, connection } = NO_CHANNELS;
  /** The channels to read again. */
  let isAllDue = false;
  const due = new Set<string>();
  /** What came while the list was on its way, which may be older. */
  const meanwhile: [string, ChatMessage][] = [];
  /** Open channels that somebody looks at, and how many do. */
  const watched = new Map<string, number>();

  function publish() {
    const channels = sorted
      .map(({ shown }) => shown)
      .filter(
        ({ joined, hidden, kind, lastPosition }) =>
          joined && !hidden && !(kind === "place" && lastPosition === 0),
      );
    store.set({
      status,
      connection,
      channels,
      byId: new Map(sorted.map(({ shown }) => [shown.id, shown])),
      unread: channels.reduce(
        (sum, { archived, unread }) => sum + (archived ? 0 : (unread ?? 0)),
        0,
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
      const { readPosition, lastPosition, unread } = before.told;
      before.told = isCurrent(before, channel)
        ? channel
        : { ...channel, readPosition, lastPosition, unread };
      before.lastPosition = Math.max(before.lastPosition, channel.lastPosition);
      count(before);
      return;
    }
    entries.set(channel.id, {
      told: channel,
      since: new Set(),
      lastPosition: channel.lastPosition,
      readTo: 0,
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
    if (!entry) return false;
    const { position, author, deletedAt } = message;
    const isOther = author.account?.id !== accountId;
    const isLater = position > entry.told.lastPosition;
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
      before.lastPosition !== entry.shown.lastPosition
    );
  }

  const loop = createLoop(async () => {
    const isAll = isAllDue || due.size > MAX_SINGLE;
    const single = new Set(isAll ? watched.keys() : due);
    isAllDue = false;
    due.clear();
    try {
      const all = isAll ? await api.channels() : [];
      for (const { id } of all) single.delete(id);
      const others = await Promise.all(
        [...single].map((id) =>
          api.channel(id).catch((error: unknown) => {
            if (isStatus(error, 404)) return id;
            throw error;
          }),
        ),
      );
      if (isAll) {
        const listed = new Set(all.map(({ id }) => id));
        for (const id of entries.keys())
          if (!listed.has(id)) entries.delete(id);
      }
      for (const other of [...all, ...others]) {
        if (typeof other === "string") entries.delete(other);
        else if (other.joined || watched.has(other.id)) put(other);
        else entries.delete(other.id);
      }
      for (const [id, message] of meanwhile) add(id, message);
      if (isAll) status = "ready";
      sort();
      publish();
    } catch (error) {
      if (isAll) isAllDue = true;
      else for (const id of single) due.add(id);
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
      // Such as that of a place, which is not listed before something is written in it.
      if (!entries.has(channelId)) refresh(channelId);
      if (loop.isRunning()) meanwhile.push([channelId, message]);
      if (add(channelId, message)) publish();
    },
    readState(channelId: string, state: ReadState) {
      const entry = entries.get(channelId);
      // Shown again on another device.
      if (!entry && state.hidden === false) refresh(channelId);
      if (!entry || !entry.told.joined || !isCurrent(entry, state)) return;
      entry.told = { ...entry.told, ...state };
      entry.lastPosition = Math.max(entry.lastPosition, state.lastPosition);
      count(entry);
      publish();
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
      if (!entries.delete(channelId)) return;
      sort();
      publish();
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
