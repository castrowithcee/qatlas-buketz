import { describe, expect, it } from "vitest";
import { appPath } from "./app-return";
import type { NavWorkspace } from "./nav-entries";
import { currentSetting, readableAreas, settingsFrame } from "./settings-nav";

const workspace = (rights: Partial<NavWorkspace> = {}): NavWorkspace => ({
  id: "w",
  name: "Werk",
  canManageMembers: false,
  canManageSettings: false,
  canCreate: false,
  canCreateTeamspace: false,
  projects: [],
  teamspaces: [],
  canCreateBase: false,
  bases: [],
  ...rights,
});
const titles = (
  pathname: string,
  list: NavWorkspace[],
  admin = false,
): string[] | null =>
  settingsFrame(pathname, list, { admin })?.entries.map(({ title }) => title) ??
  null;

describe("settingsFrame", () => {
  it("lists every area for an owner or admin of the workspace", () => {
    const managed = workspace({
      canManageMembers: true,
      canManageSettings: true,
      canManageCatalogs: true,
    });
    expect(titles("/workspaces/w/felder", [managed])).toEqual([
      "Allgemein",
      "Mitglieder",
      "Gruppen",
      "Felder",
      "Status und Typen",
      "Etiketten",
      "Seitentypen",
      "Synonyme",
      "Export",
    ]);
  });

  it("lists only what the right allows", () => {
    const list = [workspace({ canManageMembers: true })];
    expect(titles("/workspaces/w/gruppen/g", list)).toEqual([
      "Mitglieder",
      "Gruppen",
      "Export",
    ]);
  });

  it("leaves a member without such a right the export and the own account", () => {
    const list = [workspace({ canCreate: true })];
    expect(titles("/workspaces/w/einstellungen/export", list)).toEqual([
      "Export",
    ]);
    expect(titles("/workspaces/w/kataloge", list)).toBeNull();
    expect(titles("/konto", list)).toEqual([
      "Profil",
      "Zwei-Faktor",
      "API-Tokens",
    ]);
  });

  it("gives an instance admin without membership the instance alone", () => {
    expect(titles("/admin/konten", [], true)).toEqual([
      "Workspaces",
      "Konten",
      "Protokoll",
      "Einstellungen",
      "Virenscan",
    ]);
    expect(titles("/workspaces/w/mitglieder", [], true)).toBeNull();
    expect(titles("/admin", [], false)).toBeNull();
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
    const { entries } = settingsFrame(
      "/workspaces/w/einstellungen/export",
      [workspace({ canManageSettings: true })],
      { admin: false },
    )!;
    expect(
      currentSetting(entries, "/workspaces/w/einstellungen/export")?.title,
    ).toBe("Export");
  });

  it("marks the area around the address", () => {
    const list = [workspace({ canManageCatalogs: true })];
    const { entries } = settingsFrame("/workspaces/w/kataloge", list, {
      admin: false,
    })!;
    const current = (path: string) => currentSetting(entries, path)?.title;
    expect(current("/workspaces/w/kataloge/status")).toBe("Status und Typen");
    expect(current("/workspaces/w/kataloge/synonyme")).toBe("Synonyme");
    expect(current("/workspaces/w/felder")).toBe("Felder");
    // The address that leads on keeps the frame, without an area of its own.
    expect(current("/workspaces/w/kataloge")).toBeUndefined();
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
    expect(names({ canManageMembers: true })).toEqual(["Felder", "Kataloge"]);
    expect(names({ canManageMembers: true, canManageCatalogs: true })).toEqual(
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
