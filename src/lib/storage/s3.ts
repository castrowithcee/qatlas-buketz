import { Readable } from "node:stream";
import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListMultipartUploadsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { S3Config } from "./config";
import { assertStorageKey, createStorageKey, isStorageKey } from "./key";
import { measure, StorageNotFoundError, type Storage } from "./types";

// S3 allows 10,000 parts of at least 5 MiB; two parts in flight bound the memory per upload.
const MIN_PART_BYTES = 5 * 1024 * 1024;
const MAX_PARTS = 10_000;
const PARTS_IN_FLIGHT = 2;
const CHECK_TIMEOUT_MS = 5_000;

function isMissing(error: unknown): boolean {
  // HEAD has no body to name the error, so the status is all there is.
  return (
    error instanceof S3ServiceException &&
    (error.name === "NoSuchKey" || error.name === "NotFound")
  );
}

export function s3Storage(config: S3Config): Storage {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
    // S3-compatible services do not all accept the SDK's additional checksums.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
    requestHandler: { connectionTimeout: 10_000 },
  });
  const object = (key: string) => {
    assertStorageKey(key);
    return { Bucket: config.bucket, Key: key };
  };
  // One for all checks, so that the next one removes what a check that broke off has left.
  const checkKey = createStorageKey();

  return {
    async write(key, source, maxBytes) {
      const target = object(key);
      const { body, result } = measure(source, maxBytes);
      try {
        // Aborts the multipart upload itself when the body or a part fails.
        await new Upload({
          client,
          params: { ...target, Body: body },
          partSize: Math.max(MIN_PART_BYTES, Math.ceil(maxBytes / MAX_PARTS)),
          queueSize: PARTS_IN_FLIGHT,
        }).done();
      } finally {
        body.destroy();
      }
      return result();
    },

    async read(key, range) {
      try {
        const { Body } = await client.send(
          new GetObjectCommand({
            ...object(key),
            ...(range && { Range: `bytes=${range.start}-${range.end}` }),
          }),
        );
        return Body as Readable;
      } catch (error) {
        if (isMissing(error)) throw new StorageNotFoundError();
        throw error;
      }
    },

    async stat(key) {
      try {
        const head = await client.send(new HeadObjectCommand(object(key)));
        return { size: head.ContentLength ?? 0 };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async delete(key) {
      await client.send(new DeleteObjectCommand(object(key)));
    },

    // What a crashed process leaves in S3 are unfinished multipart uploads.
    async removeStale(olderThanMs) {
      const limit = Date.now() - olderThanMs;
      let removed = 0;
      let marker: { KeyMarker?: string; UploadIdMarker?: string } = {};
      for (;;) {
        const page = await client.send(
          new ListMultipartUploadsCommand({ Bucket: config.bucket, ...marker }),
        );
        for (const { Key, UploadId, Initiated } of page.Uploads ?? []) {
          // The bucket may be shared: only keys of this app are touched.
          if (!Key || !isStorageKey(Key)) continue;
          if (!Initiated || Initiated.getTime() > limit) continue;
          await client.send(
            new AbortMultipartUploadCommand({
              Bucket: config.bucket,
              Key,
              UploadId,
            }),
          );
          removed += 1;
        }
        if (!page.IsTruncated) return removed;
        marker = {
          KeyMarker: page.NextKeyMarker,
          UploadIdMarker: page.NextUploadIdMarker,
        };
      }
    },

    async check() {
      const target = object(checkKey);
      // Without it a server that accepts and stays silent would hold the check for good.
      const inTime = () => ({
        abortSignal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      await client.send(
        new PutObjectCommand({ ...target, Body: checkKey }),
        inTime(),
      );
      try {
        const { Body } = await client.send(
          new GetObjectCommand(target),
          inTime(),
        );
        if ((await Body?.transformToString()) !== checkKey) {
          throw new Error("The storage gives back something else");
        }
      } finally {
        await client.send(new DeleteObjectCommand(target), inTime());
      }
      return { freeBytes: null };
    },
  };
}
