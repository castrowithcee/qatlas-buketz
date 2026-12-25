import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ReaderUnavailableError } from "@/lib/reader/client";
import { askReader } from "./archive";

const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ getStorage: () => ({ read }) }));
afterEach(() => read.mockReset());

const archive = { storageKey: "k", size: 1, sha256: "" };

describe("askReader", () => {
  it("sends the archive again from its start while the reader is busy", async () => {
    read.mockImplementation(async () => Readable.from([Buffer.from("x")]));
    const ask = vi
      .fn()
      .mockRejectedValueOnce(new ReaderUnavailableError("status 503", 503))
      .mockResolvedValueOnce("read");
    expect(await askReader(archive, ask, 0)).toBe("read");
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("leaves any other error to the next try of the job", async () => {
    read.mockImplementation(async () => Readable.from([Buffer.from("x")]));
    const ask = vi
      .fn()
      .mockRejectedValue(new ReaderUnavailableError("no usable answer"));
    await expect(askReader(archive, ask, 0)).rejects.toThrow("no usable");
    expect(ask).toHaveBeenCalledOnce();
  });
});
