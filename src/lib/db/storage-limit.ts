/**
 * The workspace takes no more contents, because it has reached the limit of its storage. Thrown by the outermost
 * transaction, which is rolled back then. Tells nothing about how much is stored or left.
 */
export class StorageLimitError extends Error {
  constructor() {
    super("The workspace has reached the limit of its storage");
    this.name = "StorageLimitError";
  }
}

/** app.require_storage raises it, whichever way a content comes in. */
const STORAGE_LIMIT_STATE = "BZ002";

/** The error of the driver as a StorageLimitError when it is one, any other as it is. */
export const namedStorageLimit = (error: unknown): unknown =>
  (error as { code?: unknown } | null)?.code === STORAGE_LIMIT_STATE
    ? new StorageLimitError()
    : error;
