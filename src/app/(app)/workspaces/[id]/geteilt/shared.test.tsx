// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceHome } from "@/app/_ui/nav-entries";
import { listGrantedApps, type GrantedApp } from "@/lib/apps";
import { listSharedWithMe } from "@/lib/shares";
import { ownWorkspaces } from "../../../own-workspaces";
import SharedPagesPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
  notFound: () => {
    throw new Error("404");
  },
}));
vi.mock("@/lib/auth/access", () => ({
  getSessionActor: async () => ({ accountId: "a" }),
}));
vi.mock("@/lib/auth/page", () => ({ requireSession: vi.fn() }));
vi.mock("@/lib/apps", () => ({ listGrantedApps: vi.fn() }));
vi.mock("@/lib/shares", () => ({
  listSharedWithMe: vi.fn(),
  readPublicMarks: async () => null,
}));
// A guest of the workspace who sees no place in it.
vi.mock("@/lib/workspaces", () => ({
  listOwnWorkspaces: async () => [
    { id: "w", name: "Werk", canManageMembers: false },
  ],
}));
vi.mock("@/lib/projects", () => ({
  getWorkspaceProjects: async () => ({ canCreate: false, projects: [] }),
  listOwnProjects: async () => null,
}));
vi.mock("@/lib/teamspaces", () => ({
  getWorkspaceTeamspaces: async () => null,
}));
vi.mock("@/lib/bases", () => ({
  getWorkspaceBases: async () => null,
  listOwnBases: async () => null,
}));
vi.mock("@/lib/personal", () => ({ listPersonal: async () => null }));
vi.mock("@/lib/permissions", () => ({
  hasWorkspacePermission: async () => false,
}));

const portal: GrantedApp = {
  id: "p",
  name: "Portal",
  icon: null,
  color: null,
  canEdit: true,
};
const offer = { id: "s", title: "Angebot", canEdit: false };
const cursorId = "0197a000-0000-7000-8000-000000000001";
const apps = (items: GrantedApp[], next = false) =>
  vi.mocked(listGrantedApps).mockResolvedValue({
    items,
    next: next ? { name: "portal", id: cursorId } : null,
  });
const pages = (items: (typeof offer)[], next = false) =>
  vi.mocked(listSharedWithMe).mockResolvedValue({
    items,
    next: next ? { title: "angebot", id: cursorId } : null,
  });
const show = async (query: { nach?: string; apps?: string } = {}) =>
  render(
    (await SharedPagesPage({
      params: Promise.resolve({ id: "w" }),
      searchParams: Promise.resolve(query),
    })) as ReactElement,
  );
const home = async () =>
  workspaceHome((await ownWorkspaces()).find(({ id }) => id === "w")!);

beforeEach(() => {
  apps([]);
  pages([]);
});
afterEach(cleanup);

describe("what is shared with me", () => {
  it("has the apps beside the pages, each with what one may there", async () => {
    apps([portal, { ...portal, id: "l", name: "Lager", canEdit: false }]);
    pages([offer]);
    await show();
    const list = within(
      screen.getByRole("list", { name: "Mit mir geteilte Apps" }),
    );
    expect(
      list
        .getAllByRole("link")
        .map((link) => [link.getAttribute("href"), link.textContent]),
    ).toEqual([
      ["/workspaces/w/apps/p", "PortalBearbeiten"],
      ["/workspaces/w/apps/l", "LagerAnsehen"],
    ]);
    expect(
      screen.getByRole("link", { name: /Angebot/ }).getAttribute("href"),
    ).toBe("/workspaces/w/geteilt/s");
  });

  it("shows only what there is", async () => {
    apps([portal]);
    await show();
    expect(
      screen.queryByRole("list", { name: "Mit mir geteilte Seiten" }),
    ).toBeNull();
    expect(screen.queryByText("Hier ist nichts geteilt")).toBeNull();
    cleanup();
    apps([]);
    await show();
    expect(screen.getByText("Hier ist nichts geteilt")).toBeTruthy();
    expect(screen.getByText(/einzelne Seiten und Apps/)).toBeTruthy();
  });

  it("goes on in one list without losing the place in the other", async () => {
    apps([portal], true);
    pages([offer], true);
    await show();
    const query = (name: string) =>
      Object.fromEntries(
        new URL(
          screen.getByRole("link", { name }).getAttribute("href")!,
          "http://x",
        ).searchParams,
      );
    const further = query("Weitere Apps");
    expect(Object.keys(further)).toEqual(["apps"]);
    cleanup();
    await show(further);
    expect(listGrantedApps).toHaveBeenLastCalledWith({ accountId: "a" }, "w", {
      limit: 100,
      after: { name: "portal", id: cursorId },
    });
    expect(query("Weitere Seiten")).toMatchObject(further);
    expect(query("Zum Anfang")).toEqual({});
    cleanup();
    await show({ apps: "erfunden" });
    expect(listGrantedApps).toHaveBeenLastCalledWith({ accountId: "a" }, "w", {
      limit: 100,
      after: null,
    });
  });

  it("does not exist without a membership in the workspace", async () => {
    vi.mocked(listGrantedApps).mockResolvedValue(null);
    vi.mocked(listSharedWithMe).mockResolvedValue(null);
    await expect(show()).rejects.toThrow("404");
  });

  it("is where the workspace begins for who has but one app there", async () => {
    expect(await home()).toBe("/workspaces/w/projekte");
    apps([portal]);
    expect(await home()).toBe("/workspaces/w/geteilt");
  });
});
