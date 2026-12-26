import { readStorageConfig, type StorageConfig } from "./config";
import { filesystemStorage } from "./filesystem";
import { s3Storage } from "./s3";
import type { Storage } from "./types";

export { readStorageConfig } from "./config";
export { createStorageKey, isStorageKey } from "./key";
export {
  StorageNotFoundError,
  StorageTooLargeError,
  type ByteRange,
  type Storage,
  type StoredFile,
} from "./types";

export function createStorage(config: StorageConfig): Storage {
  return config.driver === "s3"
    ? s3Storage(config.s3)
    : filesystemStorage(config.path);
}

// Created on first use so that building the app does not need the storage values.
let storage: Storage | undefined;

export function getStorage(): Storage {
  storage ??= createStorage(readStorageConfig());
  return storage;
}
