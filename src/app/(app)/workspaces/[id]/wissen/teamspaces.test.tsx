// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TeamspaceTable, type TeamspaceRow } from "./teamspace-table";
import { TeamspaceHeader } from "./[teamspaceId]/teamspace-header";

const shown = vi.hoisted(() => ({ segments: [] as string[] }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/workspaces/w/wissen",
  useSelectedLayoutSegments: () => shown.segments,
}));
const actions = vi.hoisted(() => () => ({
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
}));
vi.mock("../projekte/actions", actions);
vi.mock("./actions", actions);

afterEach(() => {
  cleanup();
  shown.segments = [];
});

const itemsOf = (name: string) =>
  within(screen.getByRole("menu", { name, hidden: true }))
    .getAllByRole("menuitem", { hidden: true })
    .map((item) => item.textContent);

describe("the list of teamspaces", () => {
  const row: TeamspaceRow = {
    id: "a",
    name: "Vertrieb",
    version: 1,
    description: "Preise",
    archived: false,
    canManage: true,
    canEdit: true,
    use: { pages: 1, lastChange: { on: "2026-12-18", at: null, by: null } },
  };
  it("says how much each holds and offers what is allowed", () => {
    render(
      <TeamspaceTable
        workspace={{
          id: "w",
          name: "Werk",
          canManageMembers: false,
          canManageSettings: false,
          canCreate: false,
          canCreateTeamspace: false,
          projects: [],
          teamspaces: [],
        }}
        teamspaces={[
          row,
          { ...row, id: "b", name: "Leer", canManage: false, use: null },
          { ...row, id: "c", name: "Alt", archived: true },
        ]}
      />,
    );
    const cells = (name: RegExp) =>
      within(screen.getByRole("row", { name }))
        .getAllByRole("cell")
        .slice(0, 3)
        .map((cell) => cell.textContent);
    expect(cells(/Vertrieb/)).toEqual(["Preise", "1", "18.12.2026"]);
    expect(screen.getAllByText("1 Seite, 18.12.2026")).toHaveLength(2);
    expect(cells(/Leer/)).toEqual(["Preise", "0", ""]);
    const all = ["Personen", "Einstellungen", "Link kopieren"];
    expect(itemsOf("Aktionen für Vertrieb")).toEqual([
      "Umbenennen",
      ...all,
      "Archivieren",
    ]);
    expect(itemsOf("Aktionen für Leer")).toEqual(all);
    expect(itemsOf("Aktionen für Alt")).toEqual(["Umbenennen", ...all]);
  });
});

describe("the header of a teamspace", () => {
  const header = (allowed: boolean, archived = false) =>
    render(
      <TeamspaceHeader
        workspaceId="w"
        teamspace={{ id: "t", name: "Vertrieb", version: 1, archived }}
        canManage={allowed}
        canEdit={allowed}
      />,
    );
  const menu = "Aktionen für Teamspace Vertrieb";
  const links = () =>
    screen
      .getAllByRole("link")
      .map((link) => link.textContent || link.getAttribute("aria-label"));

  it("offers the main action and what is behind the menu", () => {
    header(true);
    expect(screen.getByRole("heading", { name: "Vertrieb" })).toBeTruthy();
    expect(links()).toEqual(["Zurück zum Wissen", "Wissen", "Seite"]);
    expect(itemsOf(menu)).toEqual([
      "Umbenennen",
      "Personen",
      "Einstellungen",
      "Link kopieren",
      "Archivieren",
    ]);
  });

  it("offers a reader no change", () => {
    header(false, true);
    expect(links()).toEqual(["Zurück zum Wissen", "Wissen"]);
    expect(itemsOf(menu)).toEqual([
      "Personen",
      "Einstellungen",
      "Link kopieren",
    ]);
    expect(screen.getByText("Archiviert")).toBeTruthy();
  });

  it("leads back from its settings, and leaves the heading to a page", () => {
    shown.segments = ["einstellungen"];
    header(true);
    expect(screen.getByRole("heading", { name: "Vertrieb" })).toBeTruthy();
    expect(links()).toEqual(["Zurück zu Vertrieb", "Wissen", "Vertrieb"]);
    cleanup();
    shown.segments = ["seiten", "s"];
    header(true);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(links()).toEqual(["Wissen", "Vertrieb"]);
  });
});
