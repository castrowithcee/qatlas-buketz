import { beforeEach, expect, it, vi } from "vitest";
import { StorageTooLargeError } from "@/lib/storage/types";

// What becomes of the row and the archive. Policies, triggers and times are covered by the
// integration test.
const KEY = "key";
let row: { status: string; key: string } | undefined;
let allowed: boolean;
let stored: string[];
let listed: string[];

const query = vi.fn(async (text: string, values: unknown[] = []) => {
  if (text.startsWith("SELECT")) return { rows: row ? [row] : [], rowCount: 0 };
  if (text.startsWith("DELETE FROM file_removal")) {
    listed = listed.filter((key) => key !== values[0]);
    return { rows: [], rowCount: 1 };
  }
  if (!row) return { rows: [], rowCount: 0 };
  if (text.startsWith("DELETE FROM personal_export")) {
    row = undefined;
    listed.push(KEY);
  } else if (row.status === "pending") {
    row = { ...row, status: text.includes("'ready'") ? "ready" : "failed" };
  } else {
    return { rows: [], rowCount: 0 };
  }
  return { rows: [], rowCount: 1 };
});
vi.mock("@/lib/db", () => ({
  query,
  withActingAccount: (_actor: unknown, fn: (client: object) => unknown) =>
    fn({ query }),
}));
vi.mock("@/lib/personal/export", () => ({
  clientMayExportArea: async () => allowed,
}));
vi.mock("@/lib/log", async (original) => ({
  ...(await original<typeof import("@/lib/log")>()),
  log: vi.fn(),
}));
const write = vi.fn();
vi.mock("@/lib/storage", async () => ({
  ...(await vi.importActual<object>("@/lib/storage/types")),
  getStorage: () => ({
    write,
    delete: async (key: string) => {
      stored = stored.filter((it) => it !== key);
    },
  }),
}));
const closed = vi.fn(async () => {});
const exportOwnArea = vi.fn();
vi.mock("./own-area", () => ({ exportOwnArea }));

const { runPersonalExport } = await import("./personal-export-job");
const run = (lastAttempt = false, stopping = false) =>
  runPersonalExport(
    {
      actor: { accountId: "a", tokenId: "t" },
      workspaceId: "w",
      exportId: "e",
    },
    lastAttempt,
    () => stopping,
  );

beforeEach(() => {
  row = { status: "pending", key: KEY };
  allowed = true;
  stored = [];
  listed = [];
  closed.mockClear();
  write.mockReset();
  write.mockImplementation(async (key: string) => {
    stored.push(key);
    return { size: 5 };
  });
  exportOwnArea.mockReset();
  exportOwnArea.mockImplementation(async () => ({
    status: "ok",
    chunks: { return: closed },
  }));
});

it("stores the archive under the key of the export", async () => {
  await run();
  expect(row?.status).toBe("ready");
  expect(stored).toEqual([KEY]);
  expect(closed).toHaveBeenCalledOnce();
});

it("does nothing for an export that is over", async () => {
  for (const before of [undefined, { status: "ready", key: KEY }]) {
    row = before;
    await run();
  }
  expect(exportOwnArea).not.toHaveBeenCalled();
});

it("tells the archive to go on only while it is wanted", async () => {
  await run();
  const { authenticated } = exportOwnArea.mock.lastCall![2];
  row = { status: "pending", key: KEY };
  expect(await authenticated()).toBe(true);
  allowed = false;
  expect(await authenticated()).toBe(false);
  allowed = true;
  row = undefined;
  expect(await authenticated()).toBe(false);
});

it.each([
  ["the rights ended", () => (allowed = false)],
  ["the export was discarded", () => (row = undefined)],
])("leaves nothing when %s", async (_what, end) => {
  // Before the first look, in the middle, and after all of it was written.
  for (const at of ["start", "middle", "end"]) {
    row = { status: "pending", key: KEY };
    allowed = true;
    listed = [];
    write.mockImplementation(async (key: string) => {
      end();
      if (at === "middle") throw new Error("access_lost");
      stored.push(key);
      return { size: 5 };
    });
    if (at === "start") end();
    await run();
    expect({ at, row, stored, listed }).toEqual({
      at,
      row: undefined,
      stored: [],
      listed: [],
    });
  }
});

it("tries again after a fault and gives up in the last attempt", async () => {
  write.mockRejectedValue(new Error("storage"));
  await expect(run()).rejects.toThrow("storage");
  expect(row?.status).toBe("pending");
  await expect(run(true)).rejects.toThrow("storage");
  expect(row?.status).toBe("failed");
  expect(closed).toHaveBeenCalledTimes(2);
});

it("does not try again what is too large", async () => {
  write.mockRejectedValue(new StorageTooLargeError(1));
  await run();
  expect(row?.status).toBe("failed");
});

it("leaves an export to the worker that is at it", async () => {
  exportOwnArea.mockResolvedValue({ status: "busy", own: true });
  await expect(run(true)).rejects.toThrow("Another worker");
  expect(row?.status).toBe("pending");
});

it("keeps what another worker has finished meanwhile", async () => {
  write.mockImplementation(async (key: string) => {
    stored.push(key);
    row = { status: "ready", key: KEY };
    throw new Error("access_lost");
  });
  await run();
  expect(row?.status).toBe("ready");
  expect(stored).toEqual([KEY]);
});
