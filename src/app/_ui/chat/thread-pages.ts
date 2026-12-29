import type { ChatApi, ChatMessage, ChatThread } from "./api";
import { createLoop } from "./loop";
import { createStore, type Store } from "./store";

/** Changes close together make one request. */
const CHANGE_MS = 300;

export type ThreadPagesState = {
  /** failed: the last request did not work, which it goes on trying. */
  status: "loading" | "ready" | "failed";
  /** The one with the latest reply first. */
  threads: ChatThread[];
  hasMore: boolean;
};
export const NO_THREAD_PAGES: ThreadPagesState = {
  status: "loading",
  threads: [],
  hasMore: false,
};

export type ThreadPages = Store<ThreadPagesState> & {
  /** Another page. It does nothing while one is loading or there is none. */
  more: () => void;
  close: () => void;
};
/** What the stream tells it, see workspace-chat.ts. */
export type ThreadPagesInput = {
  /** Something may have happened that nobody told of. */
  missed: () => void;
  /** A message of a channel, as it is now. */
  message: (message: ChatMessage) => void;
  /** Something happened in a thread that the account takes part in. */
  changed: (threadId: string) => void;
};

/** The threads that the account takes part in, page by page, while somebody looks at them. */
export function createThreadPages(
  api: Pick<ChatApi, "threads">,
  {
    onRead,
    onClose,
  }: { onRead: (thread: ChatThread) => void; onClose: () => void },
): ThreadPages & ThreadPagesInput {
  let threads = new Map<string, ChatThread>();
  /** Null at the start, and once all are there. */
  let cursor: string | null = null;
  let status: ThreadPagesState["status"] = "loading";
  /** Those that are there are read again, as many as they are. */
  let isAllDue = true;
  /** What came while a page was on its way, which may be older. */
  const meanwhile: ChatMessage[] = [];
  const store = createStore(NO_THREAD_PAGES);

  function publish() {
    store.set({
      status,
      threads: [...threads.values()]
        // Without a reply that is not deleted it is none any more.
        .filter(({ message }) => message.thread !== null)
        .sort((a, b) =>
          b.message.thread!.lastReplyAt.localeCompare(
            a.message.thread!.lastReplyAt,
          ),
        ),
      hasMore: cursor !== null,
    });
  }

  function put(message: ChatMessage): boolean {
    const thread = threads.get(message.id);
    if (!thread || thread.message.revision >= message.revision) return false;
    threads.set(message.id, { ...thread, message });
    return true;
  }

  const loop = createLoop(async () => {
    const isAll = isAllDue;
    isAllDue = false;
    const read = new Map(isAll ? [] : threads);
    let next = isAll ? null : cursor;
    try {
      do {
        const page = await api.threads(next);
        for (const thread of page.data) {
          read.set(thread.id, thread);
          onRead(thread);
        }
        next = page.nextCursor;
      } while (isAll && next !== null && read.size < threads.size);
      threads = read;
      cursor = next;
      for (const message of meanwhile) put(message);
      status = "ready";
      publish();
    } catch (error) {
      isAllDue ||= isAll;
      status = "failed";
      publish();
      throw error;
    } finally {
      meanwhile.length = 0;
    }
  });

  function reload(afterMs: number) {
    isAllDue = true;
    loop.request(afterMs);
  }

  loop.request();
  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    more() {
      if (cursor !== null && loop.isIdle()) loop.request();
    },
    close() {
      loop.stop();
      onClose();
    },
    missed: () => reload(CHANGE_MS),
    message(message) {
      if (loop.isRunning()) meanwhile.push(message);
      if (put(message)) publish();
    },
    changed(threadId) {
      if (!threads.has(threadId)) reload(CHANGE_MS);
    },
  };
}
