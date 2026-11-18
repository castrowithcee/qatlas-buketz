import { createHash, randomBytes } from "node:crypto";

/** The recognizable lead lets secret scanners and humans tell an API token from other strings. */
export const TOKEN_PREFIX = "bkt_";
const TOKEN_BYTES = 32;
// base64url of 32 bytes, without padding.
const TOKEN_FORMAT = /^bkt_[A-Za-z0-9_-]{43}$/;
const DISPLAY_RANDOM_CHARS = 6;

export type NewApiToken = {
  /** Shown to the person exactly once; never stored or logged. */
  token: string;
  hash: string;
  /** Safe to show and store: enough to tell tokens apart, far too little to guess one. */
  displayPrefix: string;
};

export function createApiTokenValue(): NewApiToken {
  const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
  return {
    token,
    hash: hashApiToken(token),
    displayPrefix: token.slice(0, TOKEN_PREFIX.length + DISPLAY_RANDOM_CHARS),
  };
}

/**
 * A plain hash suffices: the token carries 256 random bits, so neither a salt nor a slow hash
 * would make it harder to recover from a database dump.
 */
export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Cheap rejection before any database lookup. */
export function isApiTokenFormat(token: string): boolean {
  return TOKEN_FORMAT.test(token);
}
