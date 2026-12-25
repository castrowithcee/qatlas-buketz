import { beforeEach, expect, it, vi } from "vitest";
import { listOnlyApps, type OwnApp } from "@/lib/apps";
import HomePage from "./page";

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => {} }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`to ${to}`);
  },
}));
vi.mock("@/lib/auth/page", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/apps", () => ({ listOnlyApps: vi.fn() }));
vi.mock("./own-workspaces", () => ({
  currentActor: async () => ({ accountId: "a" }),
  ownWorkspaces: async () => [
    { id: "w", projects: [], teamspaces: [], bases: [], hasShared: true },
  ],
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
beforeEach(() => vi.clearAllMocks());

it("leads whoever has nothing but apps to the only one, or to the list", async () => {
  expect(await leads([app("lager")])).toBe("to /a/lager");
  expect(await leads([app("lager"), app("portal")])).toBe("to /a");
});

it("leaves everybody else where they were", async () => {
  expect(await leads(null)).toBe("to /workspaces/w/geteilt");
  // A new guest has nothing yet.
  expect(await leads([])).toBe("to /workspaces/w/geteilt");
});
