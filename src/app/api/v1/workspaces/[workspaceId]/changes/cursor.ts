import { changeCursorSchema } from "@/lib/api/endpoints/sync";
import { errors } from "@/lib/api/errors";
import { decodeCursor } from "@/lib/api/query";
import { SEAL_BYTES, sealer } from "@/lib/api/seal";

/** Sealed: the numbers of the sequence would tell how much happened that the reader does not see, such as in a personal area. */
const { seal, unseal } = sealer("qatlas-one change cursor");
const ID_LENGTH = 36;
/** Of every number alike, as the length of a cursor can be seen. */
const SEQ_LENGTH = String(Number.MAX_SAFE_INTEGER).length;
const CURSOR_BYTES = ID_LENGTH + SEQ_LENGTH + SEAL_BYTES;

/** Beyond the end of every sequence, which is answered like a position whose entries are gone. */
const UNKNOWN = Number.MAX_SAFE_INTEGER;

/**
 * The position a cursor stands for; refuses one of another workspace. The client starts over with one
 * that was sealed with another secret or is from before they were sealed.
 */
export function readChangeCursor(
  cursor: string,
  workspaceId: string,
  parameter: string,
): number {
  const sealed = Buffer.from(cursor, "base64url");
  const isSealed =
    sealed.length === CURSOR_BYTES && sealed.toString("base64url") === cursor;
  const position = isSealed
    ? opened(sealed)
    : { ...decodeCursor(cursor, changeCursorSchema, parameter), seq: UNKNOWN };
  if (!position) return UNKNOWN;
  if (position.workspaceId !== workspaceId.toLowerCase()) {
    throw errors.invalidRequest(
      "The cursor belongs to another workspace.",
      parameter,
      `Use the cursor of this workspace or call without '${parameter}'.`,
    );
  }
  return position.seq;
}

export const changeCursor = (workspaceId: string, seq: number): string =>
  seal(
    workspaceId.toLowerCase() + String(seq).padStart(SEQ_LENGTH, "0"),
  ).toString("base64url");

/** Null for what this server has not sealed with its secret. */
function opened(sealed: Buffer): { workspaceId: string; seq: number } | null {
  const text = unseal(sealed);
  return text === null
    ? null
    : {
        workspaceId: text.slice(0, ID_LENGTH),
        seq: Number(text.slice(ID_LENGTH)),
      };
}
