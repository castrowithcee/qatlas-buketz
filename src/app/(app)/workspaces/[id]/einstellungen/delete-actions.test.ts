import { beforeEach, expect, it, vi } from "vitest";
import { restoreWorkspaceAction } from "@/app/_ui/restore-workspace-actions";
import { deleteWorkspace, restoreWorkspace } from "@/lib/workspaces";
import { deleteWorkspaceAction } from "./delete-actions";

const next = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: next.refresh }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect ${path}`);
  },
}));
vi.mock("@/lib/workspaces", () => ({
  deleteWorkspace: vi.fn(),
  restoreWorkspace: vi.fn(),
}));

beforeEach(() => vi.clearAllMocks());

const remove = () =>
  deleteWorkspaceAction("w", { name: "Dach", code: "123 456" });

it("sends the code without spaces and puts refusals at their field", async () => {
  vi.mocked(deleteWorkspace).mockResolvedValue({ status: "name_mismatch" });
  expect(await remove()).toMatchObject({ status: "refused", field: "name" });
  expect(deleteWorkspace).toHaveBeenCalledWith(expect.any(Headers), "w", {
    name: "Dach",
    code: "123456",
  });
  vi.mocked(deleteWorkspace).mockResolvedValue({
    status: "too_many_attempts",
    retryAfter: 90,
  });
  expect(await remove()).toMatchObject({
    field: "code",
    message: expect.stringContaining("2 Minuten"),
  });
  vi.mocked(deleteWorkspace).mockResolvedValue({ status: "totp_required" });
  expect(await remove()).toMatchObject({ field: null, setup: true });
  vi.mocked(deleteWorkspace).mockResolvedValue({ status: "unauthenticated" });
  await expect(remove()).rejects.toThrow("redirect /anmelden");
});

it("reads the list again when a workspace cannot be taken back", async () => {
  vi.mocked(restoreWorkspace).mockResolvedValue({ status: "restored" });
  expect(await restoreWorkspaceAction("w")).toEqual({ status: "restored" });
  expect(next.refresh).not.toHaveBeenCalled();
  vi.mocked(restoreWorkspace).mockResolvedValue({ status: "expired" });
  expect(await restoreWorkspaceAction("w")).toMatchObject({ gone: true });
  expect(next.refresh).toHaveBeenCalled();
});
