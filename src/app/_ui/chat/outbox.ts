import { subscribeUploads, type Upload } from "../uploads/uploads";
import {
  ChatError,
  HELD_BACK,
  isMomentary,
  newId,
  NOT_UPLOADED,
  wholeMessage,
  type ChatApi,
  type ChatMessage,
} from "./api";
import { outgoingIn, readKept, readOutgoing, writeKept } from "./kept-text";
import {
  withStored,
  type PendingFile,
  type PendingFiles,
} from "./pending-files";
import { createStore, type Store } from "./store";

/** A message that the channel does not have yet, or not that this browser knows of. */
export type OutgoingMessage = {
  /** That of the message, for every try the same. */
  id: string;
  body: string;
  /** It goes out once they are uploaded. */
  files: PendingFile[];
  /** When it was written, ISO 8601. */
  at: string;
  state: "sending" | "failed";
  /** Why it failed. Null when the page was loaded again before there was an answer. */
  error: ChatError | null;
};

export type Outbox = Store<OutgoingMessage[]> & {
  add: (body: string, files?: PendingFile[]) => void;
  /** Sends a failed one again, or all of them in their order. */
  resend: (id?: string) => void;
  /** Gives up a failed one. */
  discard: (id: string) => void;
  /** Sends it without this file, or not at all when nothing else is in it. */
  dropFile: (id: string, file: PendingFile) => void;
  /** The upload of a file is through. */
  stored: (upload: Upload) => void;
  /** Ends the uploads that are left. */
  close: () => void;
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
  files,
  onSent,
}: {
  accountId: string;
  channelId: string;
  /** Without one it is on its way to the channel itself. */
  threadId?: string | null;
  api: ChatApi;
  files: Pick<PendingFiles, "stateOf" | "retry" | "forget">;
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
        : JSON.stringify(
            items.map(({ id, body, at, files }) => ({ id, body, at, files })),
          ),
    );
  }

  const find = (id: string) => store.snapshot().find((item) => item.id === id);

  function change(items: OutgoingMessage[]) {
    // Otherwise the text was dropped by signing out, and must not come back.
    if (readKept(accountId, channelId, name) !== null) keep(items);
    store.set(items);
  }

  function remove(id: string) {
    const item = find(id);
    if (!item) return;
    change(store.snapshot().filter((other) => other !== item));
    files.forget(item.files);
  }

  const setFiles = (id: string, to: PendingFile[]) =>
    change(
      store
        .snapshot()
        .map((item) => (item.id === id ? { ...item, files: to } : item)),
    );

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
  async function send({ id, body, files }: OutgoingMessage) {
    const ids = files.flatMap(({ id }) => id ?? []);
    const written = await api.write(
      channelId,
      { id, body, ...(ids.length > 0 && { files: ids }) },
      threadId,
    );
    if (written.version === 1) return wholeMessage(written, body, files);
    return api.message(channelId, id).catch(() => null);
  }

  /** The message once none of its uploads is running any more, or nothing when it was given up meanwhile. */
  const uploaded = (id: string) =>
    new Promise<OutgoingMessage | undefined>((resolve) => {
      const check = () => {
        const item = find(id);
        const isRunning = item?.files.some(
          (file) => files.stateOf(file).status === "running",
        );
        if (isRunning) return;
        for (const end of ends) end();
        resolve(item);
      };
      const ends = [subscribeUploads(check), store.subscribe(check)];
      check();
    });

  /** The error of a message whose files are not all there. */
  function missing(item: OutgoingMessage): ChatError | null {
    const failed = item.files
      .map(files.stateOf)
      .filter((state) => state.status === "failed");
    if (failed.length === 0) return null;
    const canRetry = failed.every(({ canRetry }) => canRetry);
    return new ChatError(canRetry ? 0 : 400, NOT_UPLOADED);
  }

  async function run() {
    if (running) return;
    running = true;
    for (;;) {
      const next = store.snapshot().find(({ state }) => state === "sending");
      if (!next) break;
      // Without any it goes out at once, before whatever is asked next.
      const item = next.files.length > 0 ? await uploaded(next.id) : next;
      if (!item) continue;
      try {
        const error = missing(item);
        if (error) throw error;
        const message = await send(item);
        onSent(message);
        remove(item.id);
      } catch (thrown) {
        const error = thrown instanceof ChatError ? thrown : new ChatError(0);
        if (error.field === "files") {
          // What is not sent for a day is gone, and nobody tells which of them.
          files.forget(item.files);
          setFiles(
            item.id,
            item.files.map((file) => ({ ...file, id: null })),
          );
        }
        mark(({ id }) => id === item.id, { state: "failed", error });
        // Those behind it would fail as well, or overtake it.
        if (isMomentary(error)) {
          mark(({ state }) => state === "sending", {
            state: "failed",
            error:
              error.code === NOT_UPLOADED ? new ChatError(0, HELD_BACK) : error,
          });
        }
      }
    }
    running = false;
  }

  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    add(body, files = []) {
      const items: OutgoingMessage[] = [
        ...store.snapshot(),
        {
          id: newId(),
          body,
          files,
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
      const isMeant = (item: OutgoingMessage) =>
        item.state === "failed" && (id === undefined || item.id === id);
      for (const item of store.snapshot().filter(isMeant)) {
        for (const file of item.files) {
          if (files.stateOf(file).status === "failed") files.retry(file);
        }
      }
      mark(isMeant, { state: "sending", error: null });
      void run();
    },
    discard(id) {
      if (find(id)?.state === "failed") remove(id);
    },
    dropFile(id, { key }) {
      const item = find(id);
      if (!item) return;
      const left = item.files.filter((file) => file.key !== key);
      if (left.length === 0 && !item.body.trim()) return remove(id);
      // First, or it would fail for a file that is missing.
      setFiles(id, left);
      files.forget(item.files.filter((file) => file.key === key));
    },
    stored: (upload) =>
      change(
        store.snapshot().map((item) => ({
          ...item,
          files: withStored(item.files, upload),
        })),
      ),
    close: () => files.forget(store.snapshot().flatMap(({ files }) => files)),
    arrived: remove,
  };
}
