import { expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ query }));

const { indexMessages, indexWaitingEntries, rebuildSearchStep } =
  await import("./rebuild");

it("tells whether to go on, tries later behind a lock and hides no other error", async () => {
  query.mockResolvedValueOnce({ rows: [{ done: "task" }] });
  expect(await rebuildSearchStep()).toBe("task");
  query.mockResolvedValueOnce({ rows: [{ done: null }] });
  expect(await rebuildSearchStep()).toBeNull();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "55P03" }));
  expect(await rebuildSearchStep()).toBeNull();
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "40P01" }));
  expect(await indexWaitingEntries()).toBe(false);
  query.mockRejectedValueOnce(Object.assign(new Error(), { code: "55P03" }));
  expect(await indexMessages()).toBe(false);
  query.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "22000" }));
  await expect(rebuildSearchStep()).rejects.toThrow("x");
});
