// @vitest-environment happy-dom
import { cleanup, screen, within } from "@testing-library/react";
import { renderWithTexts as render } from "@/i18n/test-texts";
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

vi.mock("@/app/(app)/workspaces/[id]/bases/actions", () => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  shown.segments = [];
});

const MANAGED = [
  "Umbenennen",
  "Symbol ändern",
  "Teilen",
  "Öffentlicher Link",
  "Einstellungen",
  "Exportieren",
  "Seiten importieren",
  "Link kopieren",
];
const READ = ["Personen", "Exportieren", "Link kopieren"];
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
          canManageGroups: false,
          canManageSettings: false,
          canCreate: false,
          canCreateTeamspace: false,
          projects: [],
          teamspaces: [],
          canCreateBase: false,
          bases: [],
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
    expect(itemsOf("Aktionen für Vertrieb")).toEqual([
      ...MANAGED,
      "Archivieren",
      "Löschen",
    ]);
    expect(itemsOf("Aktionen für Leer")).toEqual([
      "Personen",
      "Exportieren",
      "Seiten importieren",
      "Link kopieren",
    ]);
    expect(itemsOf("Aktionen für Alt")).toEqual([...MANAGED, "Löschen"]);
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
    expect(links()).toEqual(["Zurück zum Wissen", "Wissen"]);
    expect(screen.getByRole("button", { name: "Seite" })).toBeTruthy();
    expect(itemsOf(menu)).toEqual([...MANAGED, "Archivieren", "Löschen"]);
  });

  it("offers a reader no change", () => {
    header(false, true);
    expect(screen.queryByRole("button", { name: "Seite" })).toBeNull();
    expect(links()).toEqual(["Zurück zum Wissen", "Wissen"]);
    expect(itemsOf(menu)).toEqual(READ);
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

  it("leaves the main action to the files, and the heading to one of them", () => {
    shown.segments = ["dateien"];
    header(true);
    expect(screen.getByRole("heading", { name: "Vertrieb" })).toBeTruthy();
    expect(links()).toEqual(["Zurück zum Wissen", "Wissen"]);
    cleanup();
    shown.segments = ["dateien", "f"];
    header(true);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(links()).toEqual(["Wissen", "Vertrieb"]);
  });
});
