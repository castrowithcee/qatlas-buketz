import type { ChatMessage } from "./api";
import { isWrittenBy } from "./who";

/**
 * The part of a channel or thread that is held, in the order of the positions. It has no gap, except while a
 * message that was changed right after it was written is still to come. What is held stays below
 * MAX_HELD, so that no event costs more the longer all of it is.
 */
export type MessageWindow = {
  messages: ChatMessage[];
  /** Whether it reaches the last message of the channel, so that new ones belong to it. */
  atEnd: boolean;
};

export const MAX_HELD = 400;

/** The index of the first message at the position or after it. */
export function indexAt(messages: ChatMessage[], position: number): number {
  let from = 0;
  let to = messages.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (messages[middle]!.position < position) from = middle + 1;
    else to = middle;
  }
  return from;
}

/** With the message where it belongs, the same window when that changes nothing. */
export function put(held: MessageWindow, message: ChatMessage): MessageWindow {
  const { messages, atEnd } = held;
  const index = indexAt(messages, message.position);
  const before = messages[index];
  const isHeld = before?.position === message.position;
  if (isHeld && before.revision >= message.revision) return held;
  const belongs = index === messages.length ? atEnd : index > 0;
  if (!isHeld && !belongs) return held;
  return {
    atEnd,
    messages: [
      ...messages.slice(0, index),
      message,
      ...messages.slice(isHeld ? index + 1 : index),
    ],
  };
}

/** With a page that follows the held part or comes before it, the same window when it does neither. */
export function extend(
  held: MessageWindow,
  page: ChatMessage[],
): MessageWindow {
  const [first, last] = [held.messages[0], held.messages.at(-1)];
  if (
    page.length === 0 ||
    !first ||
    !last ||
    page[0]!.position > last.position + 1 ||
    page.at(-1)!.position < first.position - 1
  ) {
    return held;
  }
  const all = new Map(page.map((message) => [message.position, message]));
  for (const message of held.messages) {
    const other = all.get(message.position);
    if (!other || other.revision <= message.revision) {
      all.set(message.position, message);
    }
  }
  const messages = [...all.values()].sort((a, b) => a.position - b.position);
  return { ...held, messages };
}

/** Lets go of the side that is farther from where the person looks. */
export function trim(held: MessageWindow, look: number | null): MessageWindow {
  const { messages, atEnd } = held;
  const excess = messages.length - MAX_HELD;
  if (excess <= 0) return held;
  const isInOlderHalf =
    look !== null && indexAt(messages, look) < messages.length / 2;
  return isInOlderHalf
    ? { messages: messages.slice(0, MAX_HELD), atEnd: false }
    : { messages: messages.slice(excess), atEnd };
}

/**
 * The first message of somebody else after what was read when the channel was opened, above which
 * the line belongs. Null without one, and while the place of the line is not held.
 */
export function firstNew(
  messages: ChatMessage[],
  readPosition: number | null,
  accountId: string,
): string | null {
  if (
    readPosition === null ||
    messages.length === 0 ||
    messages[0]!.position > readPosition + 1
  ) {
    return null;
  }
  for (let i = indexAt(messages, readPosition + 1); i < messages.length; i++) {
    const { id, author } = messages[i]!;
    if (!isWrittenBy(author, accountId)) return id;
  }
  return null;
}
