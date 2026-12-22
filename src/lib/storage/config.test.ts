import { describe, expect, it } from "vitest";
import { readStorageConfig } from "./config";

const s3 = {
  STORAGE_DRIVER: "s3",
  STORAGE_S3_BUCKET: "bucket",
  STORAGE_S3_ACCESS_KEY_ID: "id",
  STORAGE_S3_SECRET_ACCESS_KEY: "secret",
};

describe("readStorageConfig", () => {
  it("defaults to the file system, also for the empty values compose passes", () => {
    const expected = {
      driver: "filesystem",
      path: "/data/files",
      maxFileBytes: 104_857_600,
    };
    expect(readStorageConfig({})).toEqual(expected);
    expect(
      readStorageConfig({
        STORAGE_DRIVER: "",
        STORAGE_PATH: "",
        STORAGE_MAX_FILE_BYTES: "",
      }),
    ).toEqual(expected);
  });

  it("reads the S3 values", () => {
    expect(readStorageConfig(s3)).toMatchObject({
      driver: "s3",
      s3: { region: "us-east-1", forcePathStyle: false, endpoint: undefined },
    });
    expect(
      readStorageConfig({ ...s3, STORAGE_S3_ENDPOINT: "http://s3:7070" }),
    ).toMatchObject({ s3: { forcePathStyle: true } });
  });

  it.each([
    [{ STORAGE_DRIVER: "ftp" }, "STORAGE_DRIVER"],
    [{ STORAGE_PATH: "data" }, "STORAGE_PATH"],
    [{ STORAGE_MAX_FILE_BYTES: "0" }, "STORAGE_MAX_FILE_BYTES"],
    [{ STORAGE_MAX_FILE_BYTES: "10MB" }, "STORAGE_MAX_FILE_BYTES"],
    [{ ...s3, STORAGE_S3_BUCKET: "" }, "STORAGE_S3_BUCKET"],
    [{ ...s3, STORAGE_S3_SECRET_ACCESS_KEY: "" }, "SECRET_ACCESS_KEY"],
    [{ ...s3, STORAGE_S3_ENDPOINT: "s3:7070" }, "STORAGE_S3_ENDPOINT"],
    [{ ...s3, STORAGE_S3_FORCE_PATH_STYLE: "yes" }, "FORCE_PATH_STYLE"],
  ])("refuses %o", (env, name) => {
    expect(() => readStorageConfig(env)).toThrow(name);
  });
});
