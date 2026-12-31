import { invalidCursor } from "@/lib/api/query";
import { sealer } from "@/lib/api/seal";
import type { ChatMessagePart } from "@/lib/chat";

/**
 * Positions in a channel as clients keep them. Sealed, as the numbers of the sequence would tell how
 * often something was changed or deleted. One of another channel or for the other use is as good as
 * none. `older` continues the messages, `changes` what happened since. For the replies in a thread
 * the id is that of the thread.
 */
const SEALERS = {
  older: sealer("qatlas-one older chat messages cursor"),
  changes: sealer("qatlas-one chat message changes cursor"),
};
/** Of every number alike, as the length of a cursor can be seen. */
const DIGITS = String(Number.MAX_SAFE_INTEGER).length;

export const chatCursor = (
  use: keyof typeof SEALERS,
  channelId: string,
  position: number,
): string =>
  SEALERS[use]
    .seal(String(position).padStart(DIGITS, "0"), channelId.toLowerCase())
    .toString("base64url");

/** Null for what this server has not sealed with its secret for this channel and use. */
export function readChatCursor(
  use: keyof typeof SEALERS,
  channelId: string,
  cursor: string,
): number | null {
  const position = SEALERS[use].unseal(
    Buffer.from(cursor, "base64url"),
    channelId.toLowerCase(),
  );
  return position === null ? null : Number(position);
}

/** What a list of messages is asked for. The id is that of the channel or thread. */
export function messagePart(
  {
    limit,
    before,
    after,
    cursor,
  }: { limit: number; before?: number; after?: number; cursor?: string },
  id: string,
): ChatMessagePart {
  if (after !== undefined) return { limit, after };
  if (cursor === undefined) return { limit, before: before ?? null };
  const position = readChatCursor("older", id, cursor);
  if (position === null) throw invalidCursor();
  return { limit, before: position };
}
