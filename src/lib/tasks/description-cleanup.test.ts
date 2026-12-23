import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DESCRIPTION_CLEANUP_JOB,
  deleteCoveredDescriptions,
} from "./description-cleanup";

const { query, enqueue, compactDescription } = vi.hoisted(() => ({
  query: vi.fn(),
  enqueue: vi.fn(),
  compactDescription: vi.fn(),
}));
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/jobs", () => ({ enqueue }));
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));
vi.mock("@/lib/pages/collab", () => ({ compactDescription }));

const updates = [Uint8Array.of(1)];
const state = Uint8Array.of(2);

/** The tasks whose log was shortened, with the checkpoint for it. */
async function clean(taskIds: string[], payload: object = {}) {
  const deleted: unknown[] = [];
  query.mockImplementation(async (sql: string, values: unknown[]) => {
    if (sql.includes("covered_task_descriptions(")) {
      return { rows: taskIds.map((taskId) => ({ taskId, revision: 3 })) };
    }
    if (sql.includes("task_description_updates(")) {
      return { rows: [{ updates: values[0] === "ready" ? null : updates }] };
    }
    deleted.push(values);
    return { rows: [] };
  });
  await deleteCoveredDescriptions(payload);
  return deleted;
}

beforeEach(() => {
  vi.clearAllMocks();
  compactDescription.mockReset().mockResolvedValue({ ok: true, state });
});

describe("the cleanup of descriptions", () => {
  it("makes a checkpoint only where there is none", async () => {
    expect(await clean(["a", "ready"])).toEqual([
      ["a", 3, state],
      ["ready", 3, null],
    ]);
    expect(compactDescription).toHaveBeenCalledTimes(1);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("goes on after a task that fails, and deletes nothing of it", async () => {
    compactDescription
      .mockRejectedValueOnce(new Error("conversion_timeout"))
      .mockResolvedValueOnce({ ok: false, error: { code: "invalid_state" } });
    expect(await clean(["a", "b", "c"])).toEqual([["c", 3, state]]);
  });

  it("leaves the rest to a job behind the last task, even if all fail", async () => {
    compactDescription.mockRejectedValue(new Error("conversion_failed"));
    const ids = Array.from({ length: 100 }, (_, n) => `${n}`);
    expect(await clean(ids, { after: "x" })).toEqual([]);
    expect(query.mock.calls[0]![1]).toEqual(["x", 100]);
    expect(enqueue.mock.calls).toEqual([
      [DESCRIPTION_CLEANUP_JOB, { after: "99" }],
    ]);
  });
});
