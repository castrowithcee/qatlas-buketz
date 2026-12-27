import { describe, expect, it } from "vitest";
import { appPath } from "./app-return";
import type { NavWorkspace } from "./nav-entries";
import {
  currentSetting,
  INSTANCE_GROUPS,
  readableAreas,
  settingsFrame,
} from "./settings-nav";

const workspace = (rights: Partial<NavWorkspace> = {}): NavWorkspace => ({
  id: "w",
  name: "Werk",
  canManageMembers: false,
  canManageGroups: false,
  canManageRoles: false,
  canManageSettings: false,
  canCreate: false,
  canCreateTeamspace: false,
  projects: [],
  teamspaces: [],
  canCreateBase: false,
  bases: [],
  ...rights,
});
const titles = (pathname: string, list: NavWorkspace[]): string[] | null =>
  settingsFrame(pathname, list)?.entries.map(({ title }) => title) ?? null;

describe("settingsFrame", () => {
  it("lists every area for an owner or admin of the workspace", () => {
    const managed = workspace({
      canManageMembers: true,
      canManageGroups: true,
      canManageRoles: true,
      canManageSettings: true,
      canManageCatalogs: true,
      canRename: true,
      canViewUsage: true,
    });
    expect(titles("/workspaces/w/felder", [managed])).toEqual([
      "Allgemein",
      "Übersicht",
      "Öffentliche Freigaben",
      "Mitglieder",
      "Gruppen",
      "Rollen",
      "Zugriffe",
      "Persönliche Bereiche",
      "Felder",
      "Status und Typen",
      "Etiketten",
      "Seitentypen",
      "Synonyme",
      "Schutz vor Bots",
      "Export",
    ]);
  });

  it("lists the protection against bots only with the right to manage the settings", () => {
    const path = "/workspaces/w/einstellungen/bots";
    const manager = [workspace({ canManageSettings: true })];
    expect(titles(path, manager)).toEqual([
      ...["Allgemein", "Schutz vor Bots", "Export"],
    ]);
    const { entries } = settingsFrame(path, manager)!;
    expect(currentSetting(entries, path)?.title).toBe("Schutz vor Bots");
    const others = [workspace({ canManageMembers: true })];
    expect(titles(path, others)).toBeNull();
  });

  it("lists the overview only with the right to see usage", () => {
    const path = "/workspaces/w/einstellungen/uebersicht";
    const viewer = [workspace({ canViewUsage: true })];
    expect(titles(path, viewer)).toEqual(["Übersicht", "Export"]);
    const { entries } = settingsFrame(path, [
      workspace({ canViewUsage: true, canManageSettings: true }),
    ])!;
    expect(currentSetting(entries, path)?.title).toBe("Übersicht");
    const manager = workspace({ canManageSettings: true });
    expect(titles("/workspaces/w/einstellungen", [manager])).not.toContain(
      "Übersicht",
    );
  });

  it("lists members and groups each by their own right", () => {
    expect(
      titles("/workspaces/w/mitglieder", [
        workspace({ canManageMembers: true }),
      ]),
    ).toEqual(["Mitglieder", "Zugriffe", "Export"]);
    const groups = [workspace({ canManageGroups: true })];
    expect(titles("/workspaces/w/gruppen/g", groups)).toEqual([
      "Gruppen",
      "Export",
    ]);
    expect(titles("/workspaces/w/mitglieder", groups)).toBeNull();
  });

  it("lists roles only with the right to manage them", () => {
    const roles = [workspace({ canManageRoles: true })];
    expect(titles("/workspaces/w/rollen/r", roles)).toEqual([
      "Rollen",
      "Export",
    ]);
    expect(titles("/workspaces/w/rollen", [workspace()])).toBeNull();
  });

  it("lists the personal areas for owners and whoever may look into them", () => {
    for (const [rights, before] of [
      [{ canRename: true }, ["Öffentliche Freigaben"]],
      [{ canInspect: true }, []],
    ] as const) {
      expect(
        titles("/workspaces/w/persoenliche-bereiche/protokoll", [
          workspace(rights),
        ]),
      ).toEqual([...before, "Persönliche Bereiche", "Export"]);
    }
    const none = [workspace({ canManageMembers: true })];
    expect(titles("/workspaces/w/persoenliche-bereiche", none)).toBeNull();
  });

  it("leaves a member without such a right the export and the own account", () => {
    const list = [workspace({ canCreate: true })];
    expect(titles("/workspaces/w/einstellungen/export", list)).toEqual([
      "Export",
    ]);
    expect(titles("/workspaces/w/kataloge", list)).toBeNull();
    expect(titles("/konto", list)).toEqual([
      "Profil",
      "Sicherheit",
      "API-Tokens",
      "Darstellung",
    ]);
    // The setup of the second factor keeps its address and belongs to the security area.
    const own = settingsFrame("/konto/zwei-faktor", list)!;
    expect(currentSetting(own.entries, "/konto/zwei-faktor")?.title).toBe(
      "Sicherheit",
    );
  });

  it("is not around the pages of the instance", () => {
    expect(titles("/admin/konten", [workspace()])).toBeNull();
  });

  it("leaves the pages of projects and teamspaces to the app", () => {
    const list = [workspace({ canManageSettings: true })];
    for (const path of [
      "/workspaces/w/projekte/p/einstellungen",
      "/workspaces/w/wissen/t/mitglieder",
    ]) {
      expect(titles(path, list)).toBeNull();
    }
  });

  it("marks the export, not the general settings around its address", () => {
    const { entries } = settingsFrame("/workspaces/w/einstellungen/export", [
      workspace({ canManageSettings: true }),
    ])!;
    expect(
      currentSetting(entries, "/workspaces/w/einstellungen/export")?.title,
    ).toBe("Export");
  });

  it("marks the area around the address", () => {
    const list = [workspace({ canManageCatalogs: true })];
    const { entries } = settingsFrame("/workspaces/w/kataloge", list)!;
    const current = (path: string) => currentSetting(entries, path)?.title;
    expect(current("/workspaces/w/kataloge/status")).toBe("Status und Typen");
    expect(current("/workspaces/w/kataloge/synonyme")).toBe("Synonyme");
    expect(current("/workspaces/w/felder")).toBe("Felder");
    // The address that leads on keeps the frame, without an area of its own.
    expect(current("/workspaces/w/kataloge")).toBeUndefined();
  });
});

describe("INSTANCE_GROUPS", () => {
  it("leads to every area of the instance", () => {
    expect(
      INSTANCE_GROUPS.map((group) => group.map(({ title }) => title)),
    ).toEqual([
      ["Übersicht"],
      ["Workspaces", "Konten", "Speicher"],
      ["Protokoll", "Schutz der Anmeldung", "Virenscan"],
      ["Einstellungen"],
    ]);
  });

  it("marks the area around the address", () => {
    const current = (path: string) =>
      currentSetting(INSTANCE_GROUPS.flat(), path)?.title;
    expect(current("/admin")).toBe("Workspaces");
    expect(current("/admin/uebersicht")).toBe("Übersicht");
    expect(current("/admin/anmeldung")).toBe("Schutz der Anmeldung");
    expect(current("/hinweise")).toBeUndefined();
  });
});

describe("appPath", () => {
  it("keeps paths of the app with their query", () => {
    expect(appPath("/workspaces/w/projekte/p?darstellung=kanban")).toBe(
      "/workspaces/w/projekte/p?darstellung=kanban",
    );
  });

  it("refuses everything that leads elsewhere", () => {
    for (const value of [
      null,
      "",
      "https://evil.test/",
      "//evil.test",
      "/\\evil.test",
      "/\t/evil.test",
      "/.//evil.test",
      "javascript:alert(1)",
      "/api/auth/sign-out",
    ]) {
      expect(appPath(value), String(value)).toBeNull();
    }
  });
});

describe("readableAreas", () => {
  it("names what the settings frame leaves out", () => {
    const names = (rights: Partial<NavWorkspace>) =>
      readableAreas(workspace(rights)).map(({ title }) => title);
    expect(names({})).toEqual(["Gruppen", "Felder", "Kataloge"]);
    expect(names({ canManageMembers: true })).toEqual([
      "Gruppen",
      "Felder",
      "Kataloge",
    ]);
    expect(names({ canManageGroups: true })).toEqual(["Felder", "Kataloge"]);
    expect(names({ canManageGroups: true, canManageCatalogs: true })).toEqual(
      [],
    );
  });
});

describe("public shares", () => {
  it("are listed for owners alone", () => {
    const owner = workspace({ canManageSettings: true, canRename: true });
    const path = "/workspaces/w/einstellungen/freigaben";
    expect(titles(path, [owner])).toContain("Öffentliche Freigaben");
    const manager = workspace({ canManageSettings: true });
    expect(titles("/workspaces/w/einstellungen", [manager])).not.toContain(
      "Öffentliche Freigaben",
    );
  });
});
