import { beforeEach, expect, it, vi } from "vitest";

// The list of contents to delete. The policies, triggers and times are covered by the integration
// tests.
let due: string[] = [];
const query = vi.fn(async (text: string, values: unknown[] = []) => {
  if (text.startsWith("DELETE FROM file_removal")) {
    due = due.filter((key) => key !== values[0]);
  }
  if (!text.startsWith("SELECT")) return { rows: [] };
  const [after, limit] = values as [string, number];
  const rows = due.filter((key) => key > after).slice(0, limit);
  return { rows: rows.map((key) => ({ key })) };
});
const storage = { delete: vi.fn(), removeStale: vi.fn() };
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/storage", () => ({ getStorage: () => storage }));
const { cleanUpFiles } = await import("./cleanup");

beforeEach(() => {
  due = Array.from({ length: 250 }, (_, i) => String(i).padStart(3, "0"));
  storage.delete.mockReset();
});

it("ends the uploads first, then deletes everything due in batches", async () => {
  await cleanUpFiles();
  expect(query.mock.calls[0]![0]).toMatch(/^DELETE FROM file_upload/);
  expect(storage.delete).toHaveBeenCalledTimes(250);
  expect(due).toEqual([]);
  expect(storage.removeStale).toHaveBeenCalled();
});

it("keeps a content on the list that the storage did not delete, and goes on", async () => {
  storage.delete.mockImplementation(async (key: string) => {
    if (key === "007") throw new Error("storage says no");
  });
  await expect(cleanUpFiles()).rejects.toThrow("storage says no");
  expect(due).toEqual(["007"]);
});
