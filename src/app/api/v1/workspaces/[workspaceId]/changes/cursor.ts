import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { changeCursorSchema } from "@/lib/api/endpoints/sync";
import { errors } from "@/lib/api/errors";
import { decodeCursor } from "@/lib/api/query";
import { readAuthSecret } from "@/lib/auth/config";

/**
 * Sealed, and never the same twice: the numbers of the sequence would tell how much happened that
 * the reader does not see, such as in a personal area.
 */
const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const ID_LENGTH = 36;
/** Of every number alike, as the length of a cursor can be seen. */
const SEQ_LENGTH = String(Number.MAX_SAFE_INTEGER).length;
const CURSOR_BYTES = NONCE_BYTES + ID_LENGTH + SEQ_LENGTH + TAG_BYTES;

let key: Buffer | undefined;
const sealingKey = () =>
  (key ??= Buffer.from(
    hkdfSync("sha256", readAuthSecret(), "", "buketz change cursor", 32),
  ));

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
    ? unseal(sealed)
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

export function changeCursor(workspaceId: string, seq: number): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, sealingKey(), nonce);
  return Buffer.concat([
    nonce,
    cipher.update(
      workspaceId.toLowerCase() + String(seq).padStart(SEQ_LENGTH, "0"),
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

/** Null for what this server has not sealed with its secret. */
function unseal(sealed: Buffer): { workspaceId: string; seq: number } | null {
  try {
    const cipher = createDecipheriv(
      CIPHER,
      sealingKey(),
      sealed.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    );
    cipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const text = Buffer.concat([
      cipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES)),
      cipher.final(),
    ]).toString();
    return {
      workspaceId: text.slice(0, ID_LENGTH),
      seq: Number(text.slice(ID_LENGTH)),
    };
  } catch {
    return null;
  }
}
