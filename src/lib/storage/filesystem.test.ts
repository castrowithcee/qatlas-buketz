import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { filesystemStorage } from "./filesystem";
import { createStorageKey, isStorageKey } from "./key";
import { StorageNotFoundError, StorageTooLargeError } from "./types";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qatlas-one-storage-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function* chunks(...parts: Uint8Array[]) {
  yield* parts;
}

const files = async () =>
  (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => entry.name);

describe("storage keys", () => {
  it("are spread over two directory levels and unique", () => {
    const key = createStorageKey();
    expect(key).toMatch(/^[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{32}$/);
    expect(isStorageKey(key)).toBe(true);
    expect(createStorageKey()).not.toBe(key);
  });
});

describe("filesystem storage", () => {
  it("checks that it works, tells what is left and leaves nothing", async () => {
    const storage = filesystemStorage(root);
    expect((await storage.check()).freeBytes).toBeGreaterThan(0);
    expect(await files()).toEqual([]);
    await rm(join(root, ".tmp"), { recursive: true });
    // Nothing can be written there.
    await writeFile(join(root, ".tmp"), "");
    await expect(storage.check()).rejects.toThrow();
  });

  it("writes, reports size and checksum, reads and deletes", async () => {
    const storage = filesystemStorage(root);
    const key = createStorageKey();
    const content = randomBytes(300_000);
    const stored = await storage.write(
      key,
      chunks(content.subarray(0, 1000), content.subarray(1000)),
      content.length,
    );
    expect(stored).toEqual({
      size: content.length,
      sha256: createHash("sha256").update(content).digest("hex"),
    });
    expect(await storage.stat(key)).toEqual({ size: content.length });
    expect(await buffer(await storage.read(key))).toEqual(content);
    expect(await buffer(await storage.read(key, { start: 1, end: 3 }))).toEqual(
      content.subarray(1, 4),
    );
    expect(await files()).toEqual([key.split("/")[2]]);

    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.stat(key)).toBeNull();
    await expect(storage.read(key)).rejects.toThrow(StorageNotFoundError);
  });

  it("stops above the limit and leaves nothing behind", async () => {
    let pulled = 0;
    async function* endless() {
      for (;;) {
        pulled += 1;
        yield new Uint8Array(1024);
      }
    }
    await expect(
      filesystemStorage(root).write(createStorageKey(), endless(), 10_000),
    ).rejects.toThrow(StorageTooLargeError);
    expect(pulled).toBeLessThan(200);
    expect(await files()).toEqual([]);
  });

  it("shows nothing under the key until complete, nor after an abort", async () => {
    const storage = filesystemStorage(root);
    const key = createStorageKey();
    async function* broken() {
      yield new Uint8Array(100_000);
      expect(await storage.stat(key)).toBeNull();
      throw new Error("connection lost");
    }
    await expect(storage.write(key, broken(), 1_000_000)).rejects.toThrow(
      "connection lost",
    );
    expect(await storage.stat(key)).toBeNull();
    expect(await files()).toEqual([]);
  });

  it("refuses every key outside the schema", async () => {
    const storage = filesystemStorage(root);
    const id = "ab".repeat(16);
    for (const key of [
      "",
      "../etc/passwd",
      "/etc/passwd",
      `ab/ab/${id}/..`,
      `../ab/${id}`,
      `ab/ab/${id}\n`,
      `cd/ab/${id}`,
      `ab/ab/${id.toUpperCase()}`,
    ]) {
      for (const use of [
        () => storage.write(key, chunks(new Uint8Array(1)), 10),
        () => storage.read(key),
        () => storage.stat(key),
        () => storage.delete(key),
      ]) {
        await expect(use()).rejects.toThrow("Invalid storage key");
      }
    }
    expect(await files()).toEqual([]);
  });

  it("removes only old temporary files", async () => {
    const storage = filesystemStorage(root);
    expect(await storage.removeStale(1000)).toBe(0);
    await mkdir(join(root, ".tmp"));
    await writeFile(join(root, ".tmp", "old"), "x");
    await writeFile(join(root, ".tmp", "new"), "x");
    const past = new Date(Date.now() - 7_200_000);
    await utimes(join(root, ".tmp", "old"), past, past);
    expect(await storage.removeStale(3_600_000)).toBe(1);
    expect(await files()).toEqual(["new"]);
  });
});
