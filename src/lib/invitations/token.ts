import { createHash, randomBytes } from "node:crypto";

const TOKEN_BYTES = 32;
// base64url of 32 bytes, without padding.
const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

/** A new invitation token; only its hash goes into the database, the token only into the mail. */
export function createInvitationToken(): { token: string; hash: string } {
  const token = randomBytes(TOKEN_BYTES).toString("base64url");
  return { token, hash: hashInvitationToken(token) };
}

/**
 * A plain hash suffices: the token carries 256 random bits, so neither a salt nor a slow hash
 * would make it harder to recover from a database dump.
 */
export function hashInvitationToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Cheap rejection before any database lookup. */
export function isInvitationTokenFormat(token: string): boolean {
  return TOKEN_FORMAT.test(token);
}
