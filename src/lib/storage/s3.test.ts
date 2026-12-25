import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListMultipartUploadsCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStorageKey } from "./key";
import { s3Storage } from "./s3";
import { StorageTooLargeError } from "./types";

// No server: only what the driver would send is checked.
const sent: { name: string; input: Record<string, unknown> }[] = [];
let answer: (command: unknown) => object;

beforeEach(() => {
  sent.length = 0;
  answer = () => ({ UploadId: "upload", ETag: "etag" });
  vi.spyOn(S3Client.prototype, "send").mockImplementation((async (command: {
    constructor: { name: string };
    input: Record<string, unknown>;
  }) => {
    sent.push({ name: command.constructor.name, input: command.input });
    return answer(command);
  }) as never);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const storage = () =>
  s3Storage({
    endpoint: "http://s3.invalid",
    region: "us-east-1",
    bucket: "bucket",
    forcePathStyle: true,
    accessKeyId: "id",
    secretAccessKey: "secret",
  });

async function* megabytes(count: number) {
  for (let i = 0; i < count; i += 1) yield new Uint8Array(1024 * 1024);
}

describe("s3 storage", () => {
  it("checks with one object that it always deletes", async () => {
    const checked = storage();
    // Nothing comes back.
    await expect(checked.check()).rejects.toThrow("something else");
    answer = () => ({
      Body: { transformToString: async () => sent[0]!.input.Key },
    });
    expect(await checked.check()).toEqual({ freeBytes: null });
    const once = [
      PutObjectCommand.name,
      GetObjectCommand.name,
      DeleteObjectCommand.name,
    ];
    expect(sent.map(({ name }) => name)).toEqual([...once, ...once]);
    expect(new Set(sent.map(({ input }) => input.Key)).size).toBe(1);
  });

  it("uses the storage key as object key", async () => {
    const key = createStorageKey();
    const stored = await storage().write(key, megabytes(1), 2 * 1024 * 1024);
    expect(stored.size).toBe(1024 * 1024);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      name: PutObjectCommand.name,
      input: { Bucket: "bucket", Key: key },
    });
  });

  it("aborts the multipart upload above the limit", async () => {
    await expect(
      storage().write(createStorageKey(), megabytes(20), 12 * 1024 * 1024),
    ).rejects.toThrow(StorageTooLargeError);
    const names = sent.map((command) => command.name);
    expect(names).toContain(AbortMultipartUploadCommand.name);
    expect(names).not.toContain(CompleteMultipartUploadCommand.name);
  });

  it("sends nothing for a key outside the schema", async () => {
    await expect(storage().delete("../other")).rejects.toThrow(
      "Invalid storage key",
    );
    await expect(storage().stat("a/b")).rejects.toThrow("Invalid storage key");
    expect(sent).toEqual([]);
  });

  it("aborts only old unfinished uploads of its own keys", async () => {
    const old = new Date(Date.now() - 7_200_000);
    const key = createStorageKey();
    answer = (command) =>
      command instanceof ListMultipartUploadsCommand
        ? {
            Uploads: [
              { Key: key, UploadId: "stale", Initiated: old },
              {
                Key: createStorageKey(),
                UploadId: "new",
                Initiated: new Date(),
              },
              { Key: "foreign/object", UploadId: "other", Initiated: old },
            ],
          }
        : {};
    expect(await storage().removeStale(3_600_000)).toBe(1);
    expect(sent.slice(1)).toMatchObject([
      {
        name: AbortMultipartUploadCommand.name,
        input: { Key: key, UploadId: "stale" },
      },
    ]);
  });
});
