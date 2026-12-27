import { beforeEach, expect, it, vi } from "vitest";
import { listOnlyApps, type OwnApp } from "@/lib/apps";
import { getInstanceAdminStatus } from "@/lib/auth/instance-admin";
import HomePage from "./page";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => {} }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
vi.mock("@/lib/auth/page", () => ({
  requireSession: async () => ({ user: { id: "a" } }),
}));
vi.mock("@/lib/auth/instance-admin", () => ({
  getInstanceAdminStatus: vi.fn(),
}));
vi.mock("@/lib/apps", () => ({ listOnlyApps: vi.fn() }));
const [deletedWorkspaces, ownWorkspaces] = vi.hoisted(() => [vi.fn(), vi.fn()]);
vi.mock("./own-workspaces", () => ({
  currentActor: async () => ({ accountId: "a" }),
  deletedWorkspaces,
  ownWorkspaces,
}));

const app = (address: string): OwnApp => ({
  ...{ id: address, name: address, icon: null, color: null },
  ...{ canEdit: false, address },
});
const leads = async (apps: OwnApp[] | null) => {
  vi.mocked(listOnlyApps).mockResolvedValue(apps);
  return HomePage().then(
    () => "nowhere",
    ({ message }: Error) => message,
  );
};
const isAdmin = (admin: boolean) =>
  vi.mocked(getInstanceAdminStatus).mockResolvedValue({ admin, totp: false });
beforeEach(() => {
  vi.clearAllMocks();
  deletedWorkspaces.mockResolvedValue([]);
  ownWorkspaces.mockResolvedValue([
    { id: "w", projects: [], teamspaces: [], bases: [], hasShared: true },
  ]);
  isAdmin(false);
});

it("leads whoever has nothing but apps to the only one, or to the list", async () => {
  expect(await leads([app("lager")])).toBe("to /a/lager");
  expect(await leads([app("lager"), app("portal")])).toBe("to /a");
});

it("leaves everybody else where they were", async () => {
  expect(await leads(null)).toBe("to /workspaces/w/geteilt");
  // A new guest has nothing yet.
  expect(await leads([])).toBe("to /workspaces/w/geteilt");
});

it("does not lead an owner past a workspace that can still be taken back", async () => {
  deletedWorkspaces.mockResolvedValue([{ id: "d" }]);
  expect(await leads([app("lager")])).toBe("to /workspaces/w/geteilt");
});

it("leads an instance admin to the instance only without a workspace", async () => {
  isAdmin(true);
  expect(await leads(null)).toBe("to /workspaces/w/geteilt");
  ownWorkspaces.mockResolvedValue([]);
  expect(await leads(null)).toBe("to /admin/uebersicht");
  deletedWorkspaces.mockResolvedValue([{ id: "d" }]);
  expect(await leads(null)).toBe("to /admin/uebersicht");
  isAdmin(false);
  expect(await leads(null)).toBe("nowhere");
});
