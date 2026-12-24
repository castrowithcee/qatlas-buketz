import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { StorageNotFoundError } from "@/lib/storage/types";

const FILE = "0b0c9a52-6f0e-4f0a-8f5b-3f1c2a7d9e10";
const ACTOR = { accountId: FILE };

let row: object | undefined;
vi.mock("@/lib/db", () => ({
  withActingAccount: (_actor: unknown, fn: (client: object) => unknown) =>
    fn({ query: async () => ({ rows: row ? [row] : [] }) }),
}));
const read = vi.fn();
vi.mock("@/lib/storage", async () => ({
  ...(await vi.importActual<object>("@/lib/storage/types")),
  getStorage: () => ({ read }),
}));
const { openFileVersion } = await import("./export");

const version = {
  current: 2,
  name: "a.txt",
  size: 1,
  scanStatus: "clean",
  storageKey: "key",
};
const open = () => openFileVersion(ACTOR, FILE, 2);

beforeEach(() => {
  row = version;
  read.mockReset();
  read.mockImplementation(async () => Readable.from([Buffer.from("a")]));
});

describe("the content of a version", () => {
  it("is opened when the actor may have it", async () => {
    expect(await open()).toEqual({
      status: "ok",
      name: "a.txt",
      size: 1,
      content: expect.any(Readable),
    });
    expect(read).toHaveBeenCalledExactlyOnceWith("key");
  });

  it.each([
    ["a file that is gone", undefined, "unavailable"],
    [
      "an earlier version that is not to be read",
      { ...version, name: null, current: 3 },
      "replaced",
    ],
    [
      "a version that the scan took back",
      { ...version, name: null, current: 1 },
      "unavailable",
    ],
    ["a blocked version", { ...version, scanStatus: "blocked" }, "blocked"],
  ])("is not opened for %s", async (_what, found, status) => {
    row = found;
    expect(await open()).toEqual({ status });
    expect(read).not.toHaveBeenCalled();
  });

  it("can be missing in the storage, but a broken storage is an error", async () => {
    read.mockRejectedValueOnce(new StorageNotFoundError());
    expect(await open()).toEqual({ status: "unavailable" });
    read.mockRejectedValueOnce(new Error("broken"));
    await expect(open()).rejects.toThrow("broken");
  });
});
