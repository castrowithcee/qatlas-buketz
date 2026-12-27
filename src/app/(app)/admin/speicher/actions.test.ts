import { beforeEach, describe, expect, it, vi } from "vitest";
import { setStorageLimitAction } from "./actions";

const workspaces = vi.hoisted(() => ({
  listStorageLimits: vi.fn(),
  setStorageLimit: vi.fn(),
}));
const cache = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/cache", () => cache);
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/workspaces", () => workspaces);

beforeEach(() => {
  vi.resetAllMocks();
  workspaces.setStorageLimit.mockResolvedValue({
    status: "changed",
    version: 2,
  });
});

const sent = () => workspaces.setStorageLimit.mock.lastCall![2].maxBytes;

describe("setting a storage limit", () => {
  it("turns gigabytes into bytes, and nothing into no limit", async () => {
    await setStorageLimitAction("w", "12,5", 1);
    expect(sent()).toBe(12.5 * 1024 ** 3);
    await setStorageLimitAction("w", "", 1);
    expect(sent()).toBeNull();
    await setStorageLimitAction("w", "1e3", 1);
    expect(sent()).toBeNaN();
  });

  it("names the stored limit on a conflict", async () => {
    workspaces.setStorageLimit.mockResolvedValue({ status: "conflict" });
    workspaces.listStorageLimits.mockResolvedValue({
      status: "ok",
      limits: [{ workspaceId: "w", maxBytes: 25 * 1024 ** 3, version: 5 }],
    });
    const answer = await setStorageLimitAction("w", "50", 1);
    expect(answer.message).toContain("Gespeichert ist: 25 GB.");
    expect(cache.refresh).toHaveBeenCalled();
  });

  it("keeps the row of a workspace that is gone", async () => {
    workspaces.setStorageLimit.mockResolvedValue({ status: "not_found" });
    const answer = await setStorageLimitAction("w", "50", 1);
    expect(answer.tone).toBe("error");
    expect(cache.refresh).not.toHaveBeenCalled();
  });
});
