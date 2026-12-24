import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { changeCursorSchema } from "@/lib/api/endpoints/sync";
import { errors } from "@/lib/api/errors";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { readAuthSecret } from "@/lib/auth/config";

/**
 * Sealed, and never the same twice: the numbers of the sequence would tell how much happened that
 * the reader does not see, such as in a personal area.
 */
const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

let key: Buffer | undefined;
const sealingKey = () =>
  (key ??= Buffer.from(
    hkdfSync("sha256", readAuthSecret(), "", "buketz change cursor", 32),
  ));

/** Beyond the end of every sequence, which is answered like a position whose entries are gone. */
const UNKNOWN = Number.MAX_SAFE_INTEGER;

/** The position a cursor stands for; refuses one of another workspace. */
export function readChangeCursor(
  cursor: string,
  workspaceId: string,
  parameter: string,
): number {
  const sealed = unseal(cursor);
  // One from before they were sealed still names its workspace, but the client starts over.
  const position = decodeCursor(
    sealed ?? cursor,
    changeCursorSchema,
    parameter,
  );
  if (position.workspaceId !== workspaceId.toLowerCase()) {
    throw errors.invalidRequest(
      "The cursor belongs to another workspace.",
      parameter,
      `Use the cursor of this workspace or call without '${parameter}'.`,
    );
  }
  return sealed === null ? UNKNOWN : position.seq;
}

export function changeCursor(workspaceId: string, seq: number): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, sealingKey(), nonce);
  return Buffer.concat([
    nonce,
    cipher.update(
      encodeCursor({ workspaceId: workspaceId.toLowerCase(), seq }),
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

/** Null for what this server has not sealed. */
function unseal(cursor: string): string | null {
  const sealed = Buffer.from(cursor, "base64url");
  if (sealed.length <= NONCE_BYTES + TAG_BYTES) return null;
  try {
    const cipher = createDecipheriv(
      CIPHER,
      sealingKey(),
      sealed.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    );
    cipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    const text = cipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES));
    return Buffer.concat([text, cipher.final()]).toString();
  } catch {
    return null;
  }
}
