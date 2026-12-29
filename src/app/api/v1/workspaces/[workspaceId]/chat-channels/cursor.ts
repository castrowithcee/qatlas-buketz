import { sealer } from "@/lib/api/seal";

/**
 * Positions in a channel as clients keep them. Sealed, as the numbers of the sequence would tell how
 * often something was changed or deleted. One of another channel or for the other use is as good as
 * none. `older` continues the messages, `changes` what happened since. For the replies in a thread
 * the id is that of the thread.
 */
const SEALERS = {
  older: sealer("buketz older chat messages cursor"),
  changes: sealer("buketz chat message changes cursor"),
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
