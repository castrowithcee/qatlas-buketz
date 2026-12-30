import {
  ChatError,
  isStatus,
  wholeMessage,
  type ChatApi,
  type ChatMessage,
  type ChatSaid,
  type ChatThread,
  type MessagePage,
  type WrittenMessage,
} from "./api";
import { createLoop } from "./loop";
import {
  extend,
  firstNew,
  indexAt,
  isOver,
  put,
  trim,
  type MessageWindow,
} from "./message-window";
import type { Outbox, OutgoingMessage } from "./outbox";
import { createStore, type Store } from "./store";

export const PAGE = 50;
/** So many pages of changes at most, before the messages are read again instead. */
const CHANGE_PAGES = 5;
/** Hints close together make one request. */
const HINT_MS = 300;

const NONE: MessageWindow = { messages: [], atStart: false, atEnd: false };

type Loading = "idle" | "loading" | "failed";
export type ConversationState = {
  /**
   * gone: the channel or thread does not exist for the account, or not any more. failed: nothing
   * could be loaded yet, which it goes on trying.
   */
  status: "loading" | "ready" | "failed" | "gone";
  /** Of a thread the message that it hangs on. Null for a channel, and until it is known. */
  root: ChatMessage | null;
  /** The part that is held, the oldest first. */
  messages: ChatMessage[];
  /** Comes after the last message, so show it only atEnd. */
  outgoing: OutgoingMessage[];
  /** Whether there are messages before those. */
  hasOlder: boolean;
  /** Whether those reach the last message. Otherwise there are, or may be, newer ones. */
  atEnd: boolean;
  older: Loading;
  newer: Loading;
  /** The highest position known, also of messages that are not held. */
  lastPosition: number;
  /** The message above which the line for what is new belongs. Reading does not move it. */
  newFrom: string | null;
};

export type AmendResult =
  | { status: "done" }
  /** It was changed or deleted (body null) meanwhile. Try again with this version, or do not. */
  | { status: "conflict"; current: ChatMessage }
  | { status: "refused"; error: ChatError };

export type Conversation = Store<ConversationState> & {
  /** Page by page. They do nothing while that side is loading or has nothing more. */
  loadOlder: () => void;
  loadNewer: () => void;
  /** Loads the messages around one and says whether it is there now. */
  jumpTo: (messageId: string) => Promise<"shown" | "gone" | "failed">;
  /** The same for the last messages. */
  toEnd: () => Promise<"shown" | "gone" | "failed">;
  /** Tells where the person looks, so that this part is never let go. */
  lookAt: (position: number) => void;
  /** Only when the messages up to the position are in sight, in a window that has the focus. */
  seen: (position: number) => void;
  send: Outbox["add"];
  resend: (id?: string) => void;
  discard: (id: string) => void;
  dropFile: Outbox["dropFile"];
  /** Gives a message another text, based on the version the person saw. */
  change: (message: ChatMessage, body: string) => Promise<AmendResult>;
  remove: (message: ChatMessage) => Promise<AmendResult>;
  close: () => void;
};

/** A message is only held where it stands: in its channel or in its thread. */
type Origin = {
  threadId: string;
  /** The message it hangs on, when it is known already. */
  root: ChatMessage | null;
  /** The server told how far it is read. */
  onThread: (thread: ChatThread) => void;
};

/** What the stream and the outbox tell it, see workspace-chat.ts. */
export type ConversationInput = {
  /** Something may have happened that nobody told of. */
  missed: () => void;
  said: (said: ChatSaid) => void;
  /** An own message is there. */
  sent: (message: ChatMessage | null) => void;
  /** A message as a reaction has left it, without its text. */
  written: (message: WrittenMessage) => Promise<void>;
  /** The same as said, of the message that a thread hangs on. */
  root: (message: ChatMessage) => void;
};

/**
 * The messages of one channel, or the replies in one thread, while it is open. Pages, changes and
 * events come in any order: the higher revision of a message always counts, and what comes while a page is on its way is put on
 * top of it, as the page may be older.
 */
export function createConversation({
  accountId,
  channelId,
  thread = null,
  api,
  outbox,
  readPosition = null,
  lastPosition = 0,
  messageId = null,
  seen,
  onClose,
}: {
  accountId: string;
  channelId: string;
  /** With one it holds the replies instead of the messages of the channel. */
  thread?: Origin | null;
  api: ChatApi;
  outbox: Outbox;
  /** Of the moment it is opened, null when there is nothing new. Those of a thread it asks for. */
  readPosition?: number | null;
  lastPosition?: number;
  /** Where to begin, instead of what is new or the end. */
  messageId?: string | null;
  seen: (position: number) => void;
  onClose: () => void;
}): Conversation & ConversationInput {
  const threadId = thread?.threadId ?? null;
  let root = thread?.root ?? null;
  /** Of a thread, whether it is known how far it was read when it was opened. */
  let isAsked = thread === null;
  let held: MessageWindow = NONE;
  let status: ConversationState["status"] = "loading";
  let last = lastPosition;
  let older: Loading = "idle";
  let newer: Loading = "idle";
  /** Everything up to here is held or was. Null while there is nothing to go on from. */
  let cursor: string | null = null;
  let look: number | null = null;
  let closed = false;
  /** Counts the times the held part was exchanged: a page for an earlier one is of no use. */
  let turn = 0;
  let pages = 0;
  const meanwhile = new Map<string, ChatMessage>();

  const now = (): ConversationState => ({
    status,
    root,
    messages: held.messages,
    outgoing: outbox.snapshot(),
    hasOlder: held.messages.length > 0 && !held.atStart,
    atEnd: held.atEnd,
    older,
    newer,
    lastPosition: last,
    newFrom: firstNew(held, readPosition, accountId),
  });
  const store = createStore(now());
  const publish = () => {
    if (!closed) store.set(now());
  };
  const unsubscribe = outbox.subscribe(publish);

  function take(messages: ChatMessage[]) {
    for (const message of messages) {
      if (message.id === threadId) {
        if (!root || message.revision > root.revision) root = message;
        continue;
      }
      if (message.threadId !== threadId) continue;
      last = Math.max(last, message.position);
      const known = meanwhile.get(message.id);
      if (pages > 0 && !(known && known.revision >= message.revision)) {
        meanwhile.set(message.id, message);
      }
      held = put(held, message);
      outbox.arrived(message.id);
    }
    held = trim(held, look);
  }

  /** hold puts the page into the held part. */
  async function readPage(
    part: { before?: number } | { after: number },
    hold: (page: MessagePage) => void,
  ) {
    pages += 1;
    try {
      let page = await api.messages(
        channelId,
        { limit: PAGE, ...part },
        threadId,
      );
      // All that was there is gone.
      if ("before" in part && page.messages.length === 0 && page.hasNewer) {
        const after = Math.max(0, part.before! - 1);
        page = await api.messages(channelId, { limit: PAGE, after }, threadId);
      }
      if (closed) return;
      hold(page);
      take([...page.messages, ...meanwhile.values()]);
    } finally {
      pages -= 1;
      if (pages === 0) meanwhile.clear();
    }
  }

  /** Holds the messages around a position instead, or the last ones. */
  async function exchange(around: number | null) {
    const own = ++turn;
    older = newer = "idle";
    const before = around === null ? undefined : around + PAGE / 2 + 1;
    await readPage({ before }, (page) => {
      if (own !== turn) return;
      const { messages, changesCursor, hasOlder, hasNewer } = page;
      held = { messages, atStart: !hasOlder, atEnd: !hasNewer };
      // Kept when there is one: it is older than the page, so nothing is missed after it.
      cursor ??= changesCursor;
      look = around;
      status = "ready";
    });
    publish();
  }

  /** Where the held part is, to hold the same again. */
  function place(): number | null {
    const { messages, atEnd } = held;
    const end = messages.at(-1);
    if (!end) {
      const isFar =
        readPosition !== null && lastPosition - readPosition > PAGE / 2;
      return isFar ? readPosition : null;
    }
    if (atEnd && (look === null || end.position - look < PAGE / 2)) return null;
    return look ?? messages[messages.length >> 1]!.position;
  }

  /** Where the message stands, null when it does not stand here. */
  async function find(id: string): Promise<number | null> {
    try {
      const message = await api.message(channelId, id);
      return message.threadId === threadId ? message.position : null;
    } catch (error) {
      if (isStatus(error, 404)) return null;
      throw error;
    }
  }

  async function begin() {
    if (thread && !isAsked) {
      const asked = await api.thread(channelId, thread.threadId);
      if (closed) return;
      isAsked = true;
      if (asked.unread) readPosition = asked.readPosition;
      lastPosition = asked.lastPosition;
      last = Math.max(last, lastPosition);
      take([asked.message]);
      thread.onThread(asked);
    }
    let around = place();
    const own = turn;
    if (messageId) {
      around = (await find(messageId)) ?? around;
      messageId = null;
    }
    // Somebody may have jumped meanwhile.
    if (own === turn && !closed) await exchange(around);
  }

  /** What the workspace no longer keeps, now that everything else that happened is known. */
  function letGo(before: string) {
    const messages = held.messages.filter(
      (message) => !isOver(message, before),
    );
    if (messages.length === held.messages.length) return;
    held = { ...held, messages };
    publish();
    // What comes after them is not held.
    if (messages.length === 0 && !held.atEnd)
      void exchange(null).catch(() => {});
  }

  async function catchUp() {
    // The changes of the replies do not tell of it.
    if (threadId) take([await api.message(channelId, threadId)]);
    for (let i = 0; i < CHANGE_PAGES && cursor !== null; i++) {
      const changes = await api.changes(channelId, cursor, threadId);
      if (closed) return;
      take(changes.messages);
      cursor = changes.cursor;
      publish();
      if (changes.hasMore) continue;
      if (changes.expiredBefore !== null) letGo(changes.expiredBefore);
      return;
    }
    cursor = null;
    await begin();
  }

  const loop = createLoop(async () => {
    try {
      try {
        await (cursor === null ? begin() : catchUp());
      } catch (error) {
        if (!isStatus(error, 410)) throw error;
        cursor = null;
        await begin();
      }
    } catch (error) {
      if (isStatus(error, 404)) {
        turn += 1;
        held = NONE;
        root = null;
        isAsked = thread === null;
        cursor = null;
        status = "gone";
      } else if (status === "loading") status = "failed";
      publish();
      throw error;
    }
  });

  async function moveTo(around: number | null) {
    try {
      await exchange(around);
      return "shown" as const;
    } catch (error) {
      // It has taken the place of the first load.
      if (cursor === null) loop.request();
      return isStatus(error, 404) ? ("gone" as const) : ("failed" as const);
    }
  }

  const toEnd: Conversation["toEnd"] = async () => {
    if (!held.atEnd) return moveTo(null);
    look = null;
    return "shown";
  };

  async function amend(
    { id, version, files }: ChatMessage,
    body: string | null,
  ): Promise<AmendResult> {
    try {
      const written =
        body === null
          ? await api.remove(channelId, id, version)
          : await api.change(channelId, id, { version, body });
      take([wholeMessage(written, body, files)]);
      publish();
      return { status: "done" };
    } catch (error) {
      const refused = {
        status: "refused" as const,
        error: error instanceof ChatError ? error : new ChatError(0),
      };
      if (!isStatus(error, 409)) return refused;
      const current = await api.message(channelId, id).catch(() => null);
      if (!current) return refused;
      take([current]);
      publish();
      // Also after an answer that got lost.
      if (current.body === body) return { status: "done" };
      return current.version === version
        ? refused
        : { status: "conflict", current };
    }
  }

  loop.request();
  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    loadOlder() {
      const first = held.messages[0];
      if (older === "loading" || !first || held.atStart) return;
      const own = turn;
      older = "loading";
      look = first.position;
      publish();
      const from = { before: first.position };
      void readPage(from, (page) => {
        if (own === turn) held = extend(held, page, from);
      })
        .then(
          () => "idle" as const,
          () => "failed" as const,
        )
        .then((result) => {
          if (own !== turn) return;
          older = result;
          publish();
        });
    },
    loadNewer() {
      const end = held.messages.at(-1);
      if (newer === "loading" || held.atEnd || !end) return;
      const own = turn;
      const from = { after: end.position };
      newer = "loading";
      look = end.position;
      publish();
      void readPage(from, (page) => {
        if (own === turn) held = extend(held, page, from);
      })
        .then(
          () => "idle" as const,
          () => "failed" as const,
        )
        .then((result) => {
          if (own !== turn) return;
          newer = result;
          publish();
        });
    },
    async jumpTo(id) {
      let position = held.messages.find((held) => held.id === id)?.position;
      if (position === undefined) {
        try {
          const found = await find(id);
          if (found === null) return "gone";
          position = found;
        } catch {
          return "failed";
        }
      }
      const { messages } = held;
      if (messages[indexAt(messages, position)]?.position !== position) {
        return moveTo(position);
      }
      look = position;
      return "shown";
    },
    toEnd,
    lookAt(position) {
      look = position;
    },
    seen: (position) => seen(Math.min(position, last)),
    send(body, files) {
      outbox.add(body, files);
      void toEnd();
    },
    resend: outbox.resend,
    discard: outbox.discard,
    dropFile: outbox.dropFile,
    change: amend,
    remove: (message) => amend(message, null),
    close() {
      if (closed) return;
      closed = true;
      loop.stop();
      unsubscribe();
      onClose();
    },
    missed: () => loop.request(),
    async written(message) {
      const known =
        message.id === threadId
          ? root
          : held.messages.find(({ id }) => id === message.id);
      if (!known) return;
      // Its text may have changed as well, and then only the server has the right one.
      const whole =
        known.version === message.version
          ? wholeMessage(message, known.body, known.files)
          : await api.message(channelId, message.id).catch(() => null);
      if (!whole) return;
      take([whole]);
      publish();
    },
    root(message) {
      take([message]);
      publish();
    },
    said({ changesCursor, message }) {
      if (!message) return loop.request(HINT_MS);
      take([message]);
      // Until it has caught up, the changes it lacks are before this one.
      if (cursor !== null && loop.isIdle()) cursor = changesCursor;
      publish();
    },
    sent(message) {
      if (!message) return loop.request();
      take([message]);
      publish();
      const { messages, atEnd } = held;
      const index = indexAt(messages, message.position);
      const before = messages[index - 1];
      // Those between come with the stream, unless there is none.
      if (atEnd && before && before.position !== message.position - 1) {
        loop.request(HINT_MS);
      }
    },
  };
}
