import { createHash } from "node:crypto";
import { Readable } from "node:stream";

export type StoredFile = {
  size: number;
  /** SHA-256 of the content, lowercase hex. */
  sha256: string;
};

export type ByteRange = { start: number; end: number };

export type Storage = {
  /** Streams source to the key. Above maxBytes it throws and leaves nothing behind. */
  write(
    key: string,
    source: AsyncIterable<Uint8Array>,
    maxBytes: number,
  ): Promise<StoredFile>;
  /**
   * Throws StorageNotFoundError before returning the stream. With a range only those bytes, both
   * ends included, which must lie within the content.
   */
  read(key: string, range?: ByteRange): Promise<Readable>;
  /** null if there is no file under the key. */
  stat(key: string): Promise<{ size: number } | null>;
  /** Succeeds if there is nothing to delete. */
  delete(key: string): Promise<void>;
  /** Removes what crashed writes left behind and is older than olderThanMs; returns the count. */
  removeStale(olderThanMs: number): Promise<number>;
  /**
   * Writes, reads and deletes something small, and throws when that does not work. freeBytes is what
   * the volume has left, null when nobody knows.
   */
  check(): Promise<{ freeBytes: number | null }>;
};

export class StorageTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`File is larger than ${maxBytes} bytes`);
    this.name = "StorageTooLargeError";
  }
}

export class StorageNotFoundError extends Error {
  constructor() {
    super("File not found in storage");
    this.name = "StorageNotFoundError";
  }
}

/** Wraps source so that size limit and checksum apply while the bytes flow through. */
export function measure(
  source: AsyncIterable<Uint8Array>,
  maxBytes: number,
): { body: Readable; result: () => StoredFile } {
  const hash = createHash("sha256");
  let size = 0;
  async function* chunks() {
    for await (const chunk of source) {
      // A string chunk has no byteLength and would slip past the limit.
      if (!(chunk instanceof Uint8Array)) {
        throw new TypeError("Storage sources must yield bytes");
      }
      size += chunk.byteLength;
      if (size > maxBytes) throw new StorageTooLargeError(maxBytes);
      hash.update(chunk);
      yield chunk;
    }
  }
  return {
    body: Readable.from(chunks(), { objectMode: false }),
    result: () => ({ size, sha256: hash.digest("hex") }),
  };
}
