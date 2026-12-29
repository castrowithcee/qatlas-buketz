import { CHAT_FILES_MAX } from "@/lib/chat/rules";
import {
  removeUpload,
  retryUpload,
  startUpload,
  uploadsOf,
  type Upload,
} from "../uploads/uploads";
import { filesIn, readFiles, readKept, writeKept } from "./kept-text";
import { createStore, type Store } from "./store";

/** A file for a message that the channel does not have yet. */
export type PendingFile = {
  /** Of its upload. */
  key: string;
  /** Null until it is uploaded. */
  id: string | null;
  name: string;
  /** In bytes. */
  size: number;
  /** As the browser guesses it, until the server has looked at the content. */
  contentType: string;
};

export type FileState =
  | { status: "uploaded" }
  /** From 0 to 1 of the content sent. */
  | { status: "running"; progress: number }
  | { status: "failed"; message: string; canRetry: boolean };

const GONE = "Die Datei ist nicht mehr da. Hänge sie noch einmal an.";

/** Without an id and an upload its content is gone, as after a reload. */
export function stateOf(
  { id, key }: PendingFile,
  uploads: readonly Upload[],
): FileState {
  if (id !== null) return { status: "uploaded" };
  const upload = uploads.find((one) => one.key === key);
  return upload && upload.status !== "failed"
    ? { status: "running", progress: upload.progress }
    : {
        status: "failed",
        message: upload?.message ?? GONE,
        canRetry: upload?.retryable === true,
      };
}

export type PendingFiles = Store<PendingFile[]> & {
  /** Of the uploads, also of those that a message has taken over. */
  scope: string;
  stateOf: (file: PendingFile) => FileState;
  /** Uploads them at once. Returns how many there was no room for. */
  add: (files: Iterable<File>, maxBytes: number) => number;
  remove: (file: PendingFile) => void;
  retry: (file: PendingFile) => void;
  /** Hands them over to a message. Their uploads go on. */
  take: () => PendingFile[];
  /** Ends what is left of their uploads. */
  forget: (files: PendingFile[]) => void;
};

/** With the id of the one whose upload is through. */
export const withStored = (
  files: PendingFile[],
  { key, stored }: Upload,
): PendingFile[] =>
  files.map((file) =>
    file.key === key && stored
      ? { ...file, id: stored.id, contentType: stored.contentType }
      : file,
  );

/**
 * What is attached to the message that is being written in one channel or thread. The uploads go on while that is
 * closed. After a reload those are left that were through.
 */
export function createPendingFiles({
  accountId,
  channelId,
  threadId,
  url,
  onStored,
}: {
  accountId: string;
  channelId: string;
  threadId: string | null;
  /** Takes a file by POST. */
  url: string;
  /** For the messages that have taken files over. */
  onStored: (upload: Upload) => void;
}): PendingFiles {
  const name = filesIn(threadId);
  const scope = `${accountId}:chat:${channelId}:${threadId ?? ""}`;
  const kept = () => readKept(accountId, channelId, name);
  const store = createStore<PendingFile[]>(readFiles(kept() ?? "[]"));
  function set(files: PendingFile[]) {
    writeKept(
      accountId,
      channelId,
      name,
      files.length > 0 ? JSON.stringify(files) : null,
    );
    store.set(files);
  }
  const forget = (files: PendingFile[]) => {
    for (const { key } of files) removeUpload(scope, key);
  };
  function settled(upload: Upload) {
    // Without an answer that can be read it is as good as not uploaded.
    if (!upload.stored) removeUpload(scope, upload.key);
    // Otherwise they were dropped by signing out, and must not come back.
    if (kept() !== null) set(withStored(store.snapshot(), upload));
    onStored(upload);
  }
  return {
    subscribe: store.subscribe,
    snapshot: store.snapshot,
    scope,
    stateOf: (file) => stateOf(file, uploadsOf(scope)),
    add(files, maxBytes) {
      const all = [...files];
      const before = store.snapshot();
      const taken = all.slice(0, Math.max(0, CHAT_FILES_MAX - before.length));
      const added = taken.map((file): PendingFile => {
        const key = startUpload(
          scope,
          url,
          file,
          settled,
          maxBytes,
          "Diesen Channel gibt es nicht mehr.",
        );
        const { name } = uploadsOf(scope).find((one) => one.key === key)!;
        const { size, type: contentType } = file;
        return { key, id: null, name, size, contentType };
      });
      if (added.length > 0) set([...before, ...added]);
      return all.length - taken.length;
    },
    remove(file) {
      forget([file]);
      set(store.snapshot().filter(({ key }) => key !== file.key));
    },
    retry({ key }) {
      const upload = uploadsOf(scope).find((one) => one.key === key);
      if (upload?.retryable) retryUpload(scope, url, upload, settled);
    },
    take() {
      const files = store.snapshot();
      set([]);
      return files;
    },
    forget,
  };
}
