import { isAbsolute } from "node:path";

/** Environment values of the file storage. */

// Matches the volume mount in compose.yaml and the directory the Dockerfile prepares.
export const DEFAULT_STORAGE_PATH = "/data/files";
export const DEFAULT_MAX_FILE_BYTES = 100 * 1024 * 1024;
// Largest object a single S3 copy or PUT handles, far above what an attachment needs.
const MAX_FILE_BYTES_LIMIT = 5 * 1024 * 1024 * 1024;

export type S3Config = {
  /** Unset for AWS itself. */
  endpoint?: string;
  region: string;
  bucket: string;
  forcePathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
};

export type StorageConfig = { maxFileBytes: number } & (
  { driver: "filesystem"; path: string } | { driver: "s3"; s3: S3Config }
);

export function readStorageConfig(
  env: Record<string, string | undefined> = process.env,
): StorageConfig {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) throw new Error(`Environment variable ${name} is missing`);
    return value;
  };
  // Empty counts as unset: compose passes unset variables as empty strings.
  const maxFileBytes = Number(
    env.STORAGE_MAX_FILE_BYTES || DEFAULT_MAX_FILE_BYTES,
  );
  if (
    !Number.isInteger(maxFileBytes) ||
    maxFileBytes <= 0 ||
    maxFileBytes > MAX_FILE_BYTES_LIMIT
  ) {
    throw new Error(
      `Environment variable STORAGE_MAX_FILE_BYTES must be a whole number from 1 to ${MAX_FILE_BYTES_LIMIT}`,
    );
  }

  const driver = env.STORAGE_DRIVER || "filesystem";
  if (driver === "filesystem") {
    const path = env.STORAGE_PATH || DEFAULT_STORAGE_PATH;
    if (!isAbsolute(path)) {
      throw new Error(
        "Environment variable STORAGE_PATH must be an absolute path",
      );
    }
    return { driver, maxFileBytes, path };
  }
  if (driver !== "s3") {
    throw new Error(
      "Environment variable STORAGE_DRIVER must be filesystem or s3",
    );
  }

  const endpoint = env.STORAGE_S3_ENDPOINT || undefined;
  if (endpoint && !/^https?:\/\/[^/]/.test(endpoint)) {
    throw new Error(
      "Environment variable STORAGE_S3_ENDPOINT must be an http or https URL",
    );
  }
  const pathStyle = env.STORAGE_S3_FORCE_PATH_STYLE;
  if (pathStyle && !["true", "false"].includes(pathStyle)) {
    throw new Error(
      "Environment variable STORAGE_S3_FORCE_PATH_STYLE must be true or false",
    );
  }
  return {
    driver,
    maxFileBytes,
    s3: {
      endpoint,
      region: env.STORAGE_S3_REGION || "us-east-1",
      bucket: required("STORAGE_S3_BUCKET"),
      // Own endpoints mostly serve buckets as a path, AWS as a host name.
      forcePathStyle: pathStyle ? pathStyle === "true" : Boolean(endpoint),
      accessKeyId: required("STORAGE_S3_ACCESS_KEY_ID"),
      secretAccessKey: required("STORAGE_S3_SECRET_ACCESS_KEY"),
    },
  };
}
