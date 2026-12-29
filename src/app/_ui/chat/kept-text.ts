import type { OwnText } from "../own-text";
import type { PendingFile } from "./pending-files";

/**
 * Text of the chat that the server does not have yet. It outlives the channel being closed and, in
 * sessionStorage, also a reload; closing the tab drops it. Signing out drops it like unsent input,
 * by its prefix.
 */
const PREFIX = "buketz.unsent:chat:";
const OUTGOING = "outgoing";
const FILES = "files";

/** What the storage did not take. */
const memory = new Map<string, string>();

const channelKey = (accountId: string, channelId: string) =>
  `${accountId}:${channelId}:`;

export function readKept(
  accountId: string,
  channelId: string,
  name: string,
): string | null {
  const key = channelKey(accountId, channelId) + name;
  try {
    return memory.get(key) ?? sessionStorage.getItem(PREFIX + key);
  } catch {
    return null;
  }
}

export function writeKept(
  accountId: string,
  channelId: string,
  name: string,
  text: string | null,
) {
  const key = channelKey(accountId, channelId) + name;
  memory.delete(key);
  try {
    if (text === null) sessionStorage.removeItem(PREFIX + key);
    else sessionStorage.setItem(PREFIX + key, text);
  } catch {
    if (text !== null) memory.set(key, text);
  }
}

export type Draft = {
  read: () => string;
  /** Call it with every input. Empty text ends the draft. */
  write: (text: string) => void;
};

/** The name of what belongs to one of the threads of a channel, or to the channel itself. */
const nameIn = (threadId: string | null, name: string) =>
  threadId === null ? name : `thread:${threadId}:${name}`;

/** Of what is on its way to a channel or thread. */
export const outgoingIn = (threadId: string | null) =>
  nameIn(threadId, OUTGOING);
/** Of what is attached to a message that is being written. */
export const filesIn = (threadId: string | null) => nameIn(threadId, FILES);

/** What was begun for a channel or thread, or for the change of a message or reply. */
export function draftOf(
  accountId: string,
  channelId: string,
  messageId: string | null = null,
  threadId: string | null = null,
): Draft {
  const name =
    messageId === null ? nameIn(threadId, "draft") : `edit:${messageId}`;
  return {
    read: () => readKept(accountId, channelId, name) ?? "",
    write: (text) => writeKept(accountId, channelId, name, text || null),
  };
}

/** Takes everything out that was written for a channel and its threads, once it is not there any more. */
export function takeChatTexts(accountId: string, channelId: string): OwnText[] {
  const start = channelKey(accountId, channelId);
  let keys = [...memory.keys()];
  try {
    keys = keys.concat(
      Object.keys(sessionStorage)
        .filter((key) => key.startsWith(PREFIX))
        .map((key) => key.slice(PREFIX.length)),
    );
  } catch {
    // Nothing was kept without storage.
  }
  return keys
    .filter((key) => key.startsWith(start))
    .flatMap((key) => {
      const name = key.slice(start.length);
      const text = readKept(accountId, channelId, name) ?? "";
      writeKept(accountId, channelId, name, null);
      if (name.endsWith(FILES)) return [];
      return name.endsWith(OUTGOING)
        ? readOutgoing(text).map(({ body }) => body)
        : text;
    })
    .filter(Boolean)
    .map((text) => ({ label: "Nachricht", text }));
}

type Kept = { id: string; body: string; at: string; files: PendingFile[] };

function readList<T>(text: string): T[] {
  try {
    return JSON.parse(text) as T[];
  } catch {
    return [];
  }
}

export const readFiles = readList<PendingFile>;

export const readOutgoing = (text: string): Kept[] =>
  readList<Omit<Kept, "files"> & Partial<Kept>>(text).map((one) => ({
    ...one,
    // Kept by a page from before there were any.
    files: one.files ?? [],
  }));
