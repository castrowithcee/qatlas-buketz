import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReaderUnavailableError } from "@/lib/reader/client";
import { runReadJob } from "./text";

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  ping: vi.fn(),
  readText: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ query: mocks.query, withActingAccount: vi.fn() }));
vi.mock("@/lib/reader/client", async (original) => ({
  ...(await original()),
  pingReader: mocks.ping,
  readText: mocks.readText,
}));
vi.mock("@/lib/storage", async () => {
  const { Readable } = await import("node:stream");
  return {
    StorageNotFoundError: class extends Error {},
    getStorage: () => ({ read: async () => Readable.from([]) }),
  };
});

const job = { fileId: "f", version: 1 };
let failures: number;
const recorded = () =>
  mocks.query.mock.calls.filter(([sql]) =>
    String(sql).includes("record_file_text("),
  );

beforeEach(() => {
  vi.resetAllMocks();
  failures = 0;
  mocks.query.mockImplementation(async (sql: string) => {
    if (sql.includes("to_read")) {
      return { rows: [{ key: "k", size: "1", name: "a.txt" }] };
    }
    if (sql.includes("failure")) return { rows: [{ failures: ++failures }] };
    return { rows: [] };
  });
  mocks.ping.mockResolvedValue(true);
});

describe("the job files.read", () => {
  it("gives up on a file that breaks the reader off again and again", async () => {
    mocks.readText.mockRejectedValue(new ReaderUnavailableError("gone"));
    await expect(runReadJob(job, false)).rejects.toThrow("gone");
    await expect(runReadJob(job, false)).rejects.toThrow("gone");
    expect(recorded()).toEqual([]);
    await runReadJob(job, false);
    expect(recorded()[0]![1]).toEqual([
      "f",
      1,
      "unreadable",
      null,
      false,
      "crashed",
      null,
      null,
    ]);
  });

  it("never counts an absent or busy reader against the file", async () => {
    mocks.ping.mockResolvedValue(false);
    await expect(runReadJob(job, false)).rejects.toThrow("not reachable");
    mocks.ping.mockResolvedValue(true);
    mocks.readText.mockRejectedValue(new ReaderUnavailableError("busy", 503));
    // The last attempt ends without error, the file stays open.
    await runReadJob(job, true);
    expect(failures).toBe(0);
    expect(recorded()).toEqual([]);
  });
});
