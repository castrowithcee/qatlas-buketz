import { randomBytes } from "node:crypto";

// Two levels of 256 directories each, so that hundreds of thousands of files stay a few per
// directory. The key carries no metadata and is never derived from user input.
const KEY = /^([0-9a-f]{2})\/([0-9a-f]{2})\/\1\2[0-9a-f]{28}$/;

export function createStorageKey(): string {
  const id = randomBytes(16).toString("hex");
  return `${id.slice(0, 2)}/${id.slice(2, 4)}/${id}`;
}

export function isStorageKey(key: string): boolean {
  return KEY.test(key);
}

/** Both drivers call this first: anything else (path traversal included) never reaches the storage. */
export function assertStorageKey(key: string): void {
  if (!isStorageKey(key)) throw new Error("Invalid storage key");
}
