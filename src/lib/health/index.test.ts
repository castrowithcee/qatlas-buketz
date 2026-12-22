import { describe, expect, it, vi } from "vitest";

const query = vi.fn();
vi.mock("@/lib/db", () => ({ query }));
vi.mock("@/lib/log", () => ({ log: vi.fn(), errorFields: () => ({}) }));
const jobBacklog = vi.fn();
vi.mock("@/lib/jobs", () => ({
  hasRecentHeartbeat: async () => true,
  jobBacklog,
}));

const { checkHealth } = await import("./index");

describe("checkHealth", () => {
  it("reports a backlog without turning red", async () => {
    jobBacklog.mockResolvedValue({ oldestDueJobSeconds: 9000, failedJobs: 3 });
    expect(await checkHealth()).toMatchObject({
      status: "ok",
      oldestDueJobSeconds: 9000,
      failedJobs: 3,
    });
  });

  it("is an error without a database, with the backlog unknown", async () => {
    query.mockRejectedValue(new Error("down"));
    expect(await checkHealth()).toMatchObject({
      status: "error",
      db: "error",
      oldestDueJobSeconds: null,
      failedJobs: null,
    });
  });
});
