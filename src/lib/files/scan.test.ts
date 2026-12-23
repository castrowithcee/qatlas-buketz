import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const query = vi.fn();
const pingScanner = vi.fn();
const scanContent = vi.fn();
const isScanEnabled = vi.fn();
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));
vi.mock("@/lib/clamav", () => ({ pingScanner, scanContent, isScanEnabled }));
vi.mock("@/lib/storage", () => ({
  getStorage: () => ({
    read: async (key: string) => {
      if (key === "gone") throw new Error("missing");
      return [];
    },
  }),
}));
vi.mock("./upload", () => ({ maxFileBytes: () => 100 }));

const { runScanJob, runScanRound } = await import("./scan");

/** Answers the SQL of a round, with these versions due for another scan. */
function database(...due: string[]) {
  query.mockImplementation(async (sql: string, values: unknown[]) => {
    if (sql.includes("claim_rescan")) {
      const fileId = due.shift();
      return { rows: fileId ? [{ fileId, version: 1 }] : [] };
    }
    if (sql.includes("file_version_to_scan")) {
      return { rows: [{ key: values[0], size: "0" }] };
    }
    return { rows: [] };
  });
}
const calls = (name: string) =>
  query.mock.calls.filter(([sql]) => String(sql).includes(name));

beforeEach(() => {
  vi.resetAllMocks();
  isScanEnabled.mockReturnValue(true);
  scanContent.mockResolvedValue({ state: "clean" });
});
afterEach(() => vi.resetAllMocks());

describe("runScanRound", () => {
  it("does nothing while the scanner does not answer", async () => {
    pingScanner.mockRejectedValue(new Error("down"));
    await runScanRound();
    expect(query).not.toHaveBeenCalled();
  });

  it("scans the rest when one file fails, then queues what waits", async () => {
    database("gone", "there");
    await runScanRound();
    expect(calls("record_file_scan").map(([, values]) => values[0])).toEqual([
      "there",
    ]);
    expect(calls("requeue_pending_scans")).toHaveLength(1);
  });

  it("only queues what waits when the scan is turned off", async () => {
    isScanEnabled.mockReturnValue(false);
    database("there");
    await runScanRound();
    expect(pingScanner).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledTimes(1);
    expect(calls("requeue_pending_scans")).toHaveLength(1);
  });
});

describe("runScanJob", () => {
  it("is retried, but does not stay failed", async () => {
    pingScanner.mockRejectedValue(new Error("down"));
    const job = { fileId: "there", version: 1 };
    await expect(runScanJob(job, false)).rejects.toThrow("down");
    await expect(runScanJob(job, true)).resolves.toBeUndefined();
    expect(scanContent).not.toHaveBeenCalled();
  });
});
