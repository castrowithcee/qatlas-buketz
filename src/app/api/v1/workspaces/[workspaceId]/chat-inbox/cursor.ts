import { sealer } from "@/lib/api/seal";
import type { ChatInboxPosition } from "@/lib/chat";

/** Sealed: the numbers would tell how much there was that the token may not read. */
const { seal, unseal } = sealer("qatlas-one chat inbox cursor");
const ID_LENGTH = 36;
/** Of every number alike, as the length of a cursor can be seen. */
const SEQ_LENGTH = String(Number.MAX_SAFE_INTEGER).length;

export const inboxCursor = (
  workspaceId: string,
  { agentId, seq }: ChatInboxPosition,
): string =>
  seal(
    agentId + String(seq).padStart(SEQ_LENGTH, "0"),
    workspaceId.toLowerCase(),
  ).toString("base64url");

/** Null for what this server has not sealed with its secret for this workspace. */
export function readInboxCursor(
  workspaceId: string,
  cursor: string,
): ChatInboxPosition | null {
  const text = unseal(
    Buffer.from(cursor, "base64url"),
    workspaceId.toLowerCase(),
  );
  return text === null
    ? null
    : {
        agentId: text.slice(0, ID_LENGTH),
        seq: Number(text.slice(ID_LENGTH)),
      };
}
