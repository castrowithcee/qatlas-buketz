import {
  ChatError,
  type ChatApi,
  type ChatThread,
  type ReadState,
  type ThreadReadState,
} from "./api";
import { createLoop } from "./loop";
import { createReads } from "./reads";
import { createStore } from "./store";

/** Changes close together make one request. */
const CHANGE_MS = 300;

export type ThreadListState = {
  /** All unread replies in threads of the account that count, but not in archived channels. */
  unread: number;
  /** The same of each thread that is known. */
  byId: ReadonlyMap<string, number>;
};
export const NO_THREADS: ThreadListState = { unread: 0, byId: new Map() };

type Entry = ReadState & {
  /** Whether what is unread belongs in the number for all threads. */
  counts: boolean;
  channelId: string;
  isArchived: boolean;
  /** How many of its replies the number for all threads has in it. */
  counted: number;
};

/**
 * How far the account has read in the threads that it takes part in. The server tells the number for
 * all of them and the state of the latest ones. From there on the stream tells the state of each
 * thread in which something happens, and only what that changes is counted here.
 */
export function createThreadList(
  api: Pick<ChatApi, "threadStates" | "readThread">,
) {
  const entries = new Map<string, Entry>();
  /**
   * How far each thread was read here. Also of those that the account takes no part in, as somebody
   * may make it take part by a reply that is in sight already.
   */
  const seen = new Map<string, number>();
  let told = 0;
  const store = createStore(NO_THREADS);
  const reads = createReads<ThreadReadState>({
    api: {
      async read(threadId, position) {
        const entry = entries.get(threadId);
        // The account takes no part any more.
        if (!entry) throw new ChatError(404);
        return api.readThread(entry.channelId, threadId, position);
      },
    },
    onState(threadId, state) {
      const entry = entries.get(threadId);
      if (entry && state.readPosition !== null) {
        put(threadId, { ...entry, ...(state as ReadState) });
        publish();
      } else refresh();
    },
    onRefused(threadId) {
      seen.delete(threadId);
      publish();
      refresh();
    },
  });

  function publish() {
    const byId = new Map<string, number>();
    let all = told;
    for (const [id, entry] of entries) {
      const { lastPosition, isArchived, counted } = entry;
      const unread = (seen.get(id) ?? 0) >= lastPosition ? 0 : entry.unread;
      byId.set(id, isArchived ? 0 : unread);
      if (!isArchived) all += (entry.counts ? unread : 0) - counted;
    }
    store.set({ unread: Math.max(0, all), byId });
  }

  /** The numbers of a thread only grow, so that an older state is known by them. */
  function put(threadId: string, next: Entry) {
    const before = entries.get(threadId);
    const isOlder =
      before !== undefined &&
      (next.lastPosition < before.lastPosition ||
        next.readPosition < before.readPosition);
    const { counted, isArchived } = next;
    const entry = isOlder ? { ...before, counted, isArchived } : next;
    entries.set(threadId, entry);
    const position = seen.get(threadId) ?? 0;
    if (position > entry.readPosition) reads.read(threadId, position);
  }

  const loop = createLoop(async () => {
    const { data, unread, nextCursor } = await api.threadStates();
    const listed = new Set<string>();
    for (const { id, channel, ...state } of data) {
      listed.add(id);
      put(id, {
        ...(state as ReadState),
        channelId: channel.id,
        isArchived: channel.archived,
        counts: state.counts,
        counted: state.counts ? state.unread! : 0,
      });
    }
    for (const [id, entry] of entries) {
      if (listed.has(id)) continue;
      if (nextCursor === null) entries.delete(id);
      else entry.counted = entry.counts ? entry.unread : 0;
    }
    told = unread;
    publish();
  });

  function refresh() {
    loop.request(CHANGE_MS);
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    refresh,
    /** At once, as something may have passed unnoticed. */
    reload: () => loop.request(),
    flush: reads.flush,
    /** The stream told of a thread. */
    changed(
      channelId: string,
      threadId: string,
      { counts = true, ...state }: ReadState,
    ) {
      const before = entries.get(threadId);
      put(threadId, {
        ...state,
        counts,
        channelId,
        isArchived: before?.isArchived ?? false,
        counted: before?.counted ?? (counts ? state.unread : 0),
      });
      publish();
      // How much of an unknown one was counted already only the server knows, as it does of what was on its way.
      if (!before || loop.isRunning()) refresh();
    },
    /** The server told of a thread that somebody looks at. */
    know(thread: ChatThread) {
      const { id, channel, readPosition, lastPosition, unread, counts } =
        thread;
      if (readPosition === null || unread === null) return;
      put(id, {
        ...{ readPosition, lastPosition, unread, counts },
        channelId: channel.id,
        isArchived: channel.archived,
        counted: entries.get(id)?.counted ?? (counts ? unread : 0),
      });
      publish();
    },
    /** Read here, before the server knows. */
    readTo(threadId: string, position: number) {
      if (position <= (seen.get(threadId) ?? 0)) return;
      seen.set(threadId, position);
      const entry = entries.get(threadId);
      if (!entry || position <= entry.readPosition) return;
      reads.read(threadId, position);
      publish();
    },
  };
}
