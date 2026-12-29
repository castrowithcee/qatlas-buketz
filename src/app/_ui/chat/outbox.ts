import {
  ChatError,
  isMomentary,
  newId,
  wholeMessage,
  type ChatApi,
  type ChatMessage,
} from "./api";
import { outgoingIn, readKept, readOutgoing, writeKept } from "./kept-text";
import { createStore, type Store } from "./store";

/** A message that the channel does not have yet, or not that this browser knows of. */
export type OutgoingMessage = {
  /** That of the message, for every try the same. */
  id: string;
  body: string;
  /** When it was written, ISO 8601. */
  at: string;
  state: "sending" | "failed";
  /** Why it failed. Null when the page was loaded again before there was an answer. */
  error: ChatError | null;
};

export type Outbox = Store<OutgoingMessage[]> & {
  add: (body: string) => void;
  /** Sends a failed one again, or all of them in their order. */
  resend: (id?: string) => void;
  /** Gives up a failed one. */
  discard: (id: string) => void;
  /** The channel has it, however that came to be known. */
  arrived: (id: string) => void;
};

/**
 * What is on its way to one channel or thread, in the order it was written: the next one goes out once the
 * last one is there. It goes on while that is closed.
 */
export function createOutbox({
  accountId,
  channelId,
  threadId = null,
  api,
  onSent,
}: {
  accountId: string;
  channelId: string;
  /** Without one it is on its way to the channel itself. */
  threadId?: string | null;
  api: ChatApi;
  /** Null when it is there, but not how it looks by now. */
  onSent: (message: ChatMessage | null) => void;
}): Outbox {
  const name = outgoingIn(threadId);
  const store = createStore<OutgoingMessage[]>(
    readOutgoing(readKept(accountId, channelId, name) ?? "[]").map((kept) => ({
      ...kept,
      state: "failed",
      error: null,
    })),
  );
  let running = false;

  function keep(items: OutgoingMessage[]) {
    writeKept(
      accountId,
      channelId,
      name,
      items.length === 0
        ? null
        : JSON.stringify(items.map(({ id, body, at }) => ({ id, body, at }))),
    );
  }

  function remove(id: string) {
    const items = store.snapshot();
    const left = items.filter((item) => item.id !== id);
    if (left.length === items.length) return;
    // Otherwise the text was dropped by signing out, and must not come back.
    if (readKept(accountId, channelId, name) !== null) keep(left);
    store.set(left);
  }

  const mark = (
    isMeant: (item: OutgoingMessage) => boolean,
    state: Pick<OutgoingMessage, "state" | "error">,
  ) =>
    store.set(
      store
        .snapshot()
        .map((item) => (isMeant(item) ? { ...item, ...state } : item)),
    );

  /** The message as the channel has it now. It was there before when an earlier answer got lost. */
  async function send({ id, body }: OutgoingMessage) {
    const written = await api.write(channelId, { id, body }, threadId);
    if (written.version === 1) return wholeMessage(written, body, []);
    return api.message(channelId, id).catch(() => null);
  }

  async function run() {
    if (running) return;
    running = true;
    for (;;) {
      const next = store.snapshot().find(({ state }) => state === "sending");
      if (!next) break;
      try {
        const message = await send(next);
        onSent(message);
        remove(next.id);
      } catch (error) {
        const failed = {
          state: "failed" as const,
          error: error instanceof ChatError ? error : new ChatError(0),
        };
        // Those behind it would fail as well, or overtake it.
        mark(
          isMomentary(error)
            ? ({ state }) => state === "sending"
            : ({ id }) => id === next.id,
          failed,
        );
      }
    }
    running = false;
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    add(body) {
      const items: OutgoingMessage[] = [
        ...store.snapshot(),
        {
          id: newId(),
          body,
          at: new Date().toISOString(),
          state: "sending",
          error: null,
        },
      ];
      keep(items);
      store.set(items);
      void run();
    },
    resend(id) {
      mark(
        (item) =>
          item.state === "failed" && (id === undefined || item.id === id),
        { state: "sending", error: null },
      );
      void run();
    },
    discard(id) {
      const item = store.snapshot().find((other) => other.id === id);
      if (item?.state === "failed") remove(id);
    },
    arrived: remove,
  };
}
