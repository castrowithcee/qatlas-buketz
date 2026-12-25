import { createHash, randomBytes } from "node:crypto";
import {
  AbortMultipartUploadCommand,
  CreateMultipartUploadCommand,
  ListMultipartUploadsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterAll, describe, expect, it } from "vitest";
import { checkStorage } from "@/lib/instance-overview/probes";
import {
  createStorage,
  createStorageKey,
  StorageNotFoundError,
  StorageTooLargeError,
} from "@/lib/storage";
import { s3TestServer } from "./stack";

// The S3 driver against a real server.
const server = s3TestServer();
const config = {
  endpoint: server.url,
  region: "us-east-1",
  bucket: server.bucket,
  forcePathStyle: true,
  accessKeyId: server.accessKeyId,
  secretAccessKey: server.secretAccessKey,
};
const storage = createStorage({
  driver: "s3",
  maxFileBytes: 100 * 1024 * 1024,
  s3: config,
});
const client = new S3Client({
  endpoint: config.endpoint,
  region: config.region,
  forcePathStyle: true,
  credentials: config,
});
const MB = 1024 * 1024;
const keys: string[] = [];
const newKey = () => {
  keys.push(createStorageKey());
  return keys.at(-1)!;
};

async function* chunks(content: Buffer) {
  for (let at = 0; at < content.length; at += 64 * 1024) {
    yield content.subarray(at, at + 64 * 1024);
  }
}
const unfinished = async () =>
  (
    await client.send(
      new ListMultipartUploadsCommand({ Bucket: config.bucket }),
    )
  ).Uploads?.map(({ Key }) => Key) ?? [];
async function readBack(key: string): Promise<Buffer> {
  return Buffer.concat(await (await storage.read(key)).toArray());
}

afterAll(async () => {
  await Promise.all(keys.map((key) => storage.delete(key)));
});

describe("S3 storage", () => {
  it.each([
    ["a small file", 10],
    ["a file of several parts", 12 * MB],
  ])("writes, reads, stats and deletes %s", async (_, size) => {
    const key = newKey();
    const content = randomBytes(size);
    expect(await storage.write(key, chunks(content), 100 * MB)).toEqual({
      size,
      sha256: createHash("sha256").update(content).digest("hex"),
    });
    expect((await readBack(key)).equals(content)).toBe(true);
    expect(await storage.stat(key)).toEqual({ size });
    await storage.delete(key);
    await storage.delete(key);
    expect(await storage.stat(key)).toBeNull();
    await expect(storage.read(key)).rejects.toThrow(StorageNotFoundError);
  });

  it("checks that it works and leaves nothing", async () => {
    const stored = async () =>
      (
        await client.send(new ListObjectsV2Command({ Bucket: config.bucket }))
      ).Contents?.map(({ Key }) => Key) ?? [];
    const before = await stored();
    expect(await checkStorage(() => storage)).toEqual({ freeBytes: null });
    expect(await stored()).toEqual(before);
  });

  it.each([
    ["storage_refused", { secretAccessKey: "falsch" }],
    ["storage_refused", { bucket: "fehlt" }],
    ["storage_no_answer", { endpoint: "http://127.0.0.1:1" }],
  ])("tells as %s what does not work with %o", async (reason, change) => {
    const other = createStorage({
      driver: "s3",
      maxFileBytes: 1,
      s3: { ...config, ...change },
    });
    expect(await checkStorage(() => other)).toEqual({ reason });
  });

  it("leaves nothing behind above the limit", async () => {
    const key = newKey();
    await expect(
      storage.write(key, chunks(randomBytes(12 * MB)), 11 * MB),
    ).rejects.toThrow(StorageTooLargeError);
    expect(await storage.stat(key)).toBeNull();
    expect(await unfinished()).not.toContain(key);
  });

  it("removes unfinished uploads that are old enough", async () => {
    const key = newKey();
    const { UploadId } = await client.send(
      new CreateMultipartUploadCommand({ Bucket: config.bucket, Key: key }),
    );
    try {
      expect(await storage.removeStale(60 * 60 * 1000)).toBe(0);
      expect(await unfinished()).toContain(key);
      // A negative age, so that a clock that differs a little does not matter.
      expect(await storage.removeStale(-60_000)).toBeGreaterThan(0);
      expect(await unfinished()).not.toContain(key);
    } finally {
      await client
        .send(
          new AbortMultipartUploadCommand({
            Bucket: config.bucket,
            Key: key,
            UploadId,
          }),
        )
        .catch(() => {});
    }
  });
});
