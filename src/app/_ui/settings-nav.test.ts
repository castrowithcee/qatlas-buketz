import { describe, expect, it } from "vitest";
import german from "@/i18n/messages/de/frame.json";
import { appPath } from "./app-return";
import type { NavWorkspace } from "./nav-entries";
import {
  administrationStart,
  currentSetting,
  entriesOf,
  INSTANCE_GROUPS,
  readableAreas,
  settingsFrame,
  type SettingsEntry,
  workspaceGroups,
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
const EVERY: Partial<NavWorkspace> = {
  canManageMembers: true,
  canManageGroups: true,
  canManageRoles: true,
  canManageSettings: true,
  canManageCatalogs: true,
  canViewUsage: true,
  canViewAudit: true,
};
const named = ({ id }: SettingsEntry) => german.settingsNav[id];
const titles = (pathname: string, list: NavWorkspace[]): string[] | null => {
  const frame = settingsFrame(pathname, list);
  return frame && entriesOf(frame.groups).map(named);
};
const currentTitle = (pathname: string, one: NavWorkspace) => {
  const found = currentSetting(entriesOf(workspaceGroups(one)), pathname);
  return found && named(found);
};

/** Each group with its heading; what can only be read ends with "?". */
const listed = (rights: Partial<NavWorkspace>) =>
  workspaceGroups(workspace(rights)).map(({ title, entries }) => [
    title && german.settingsGroups[title],
    ...entries.map((entry) => named(entry) + (entry.isReadOnly ? "?" : "")),
  ]);

const PEOPLE = "Personen und Zugriff";
const SETTINGS = "Einstellungen";

describe("workspaceGroups", () => {
  it("lists the templates for who sees them, to change its own without the right to more", () => {
    const templates = (rights: Partial<NavWorkspace>) =>
      entriesOf(
        workspaceGroups(workspace({ seesTemplates: true, ...rights })),
      ).find(({ id }) => id === "templates");
    expect(templates({})).toMatchObject({ isReadOnly: true, hasOwn: true });
    expect(templates(EVERY)).not.toHaveProperty("isReadOnly");
    expect(templates({ seesTemplates: false })).toBeUndefined();
    expect(
      settingsFrame("/workspaces/w/einstellungen/vorlagen", [
        workspace({ seesTemplates: true }),
      ])?.isReadOnly,
    ).toBe(false);
  });

  it("lists every area for an owner", () => {
    expect(listed({ ...EVERY, canRename: true, canInspect: true })).toEqual([
      [undefined, "Übersicht", "Protokoll"],
      [
        PEOPLE,
        ...["Mitglieder", "Gruppen", "Rollen", "Zugriffe", "Agents"],
        ...["Öffentliche Freigaben", "Persönliche Bereiche"],
      ],
      [
        SETTINGS,
        ...[
          "Allgemein",
          "Felder und Kataloge",
          "Anweisungen",
          "Schutz vor Bots",
          "Export",
        ],
      ],
    ]);
  });

  it("keeps the areas of owners from an admin", () => {
    expect(listed(EVERY)).toEqual([
      [undefined, "Übersicht", "Protokoll"],
      [PEOPLE, ...["Mitglieder", "Gruppen", "Rollen", "Zugriffe", "Agents"]],
      [
        SETTINGS,
        ...[
          "Allgemein",
          "Felder und Kataloge",
          "Anweisungen",
          "Schutz vor Bots",
          "Export",
        ],
      ],
    ]);
  });

  const READ = [SETTINGS, "Felder und Kataloge?", "Anweisungen?", "Export"];
  it.each<[keyof NavWorkspace, (string | undefined)[][], string]>([
    [
      "canViewUsage",
      [[undefined, "Übersicht"], [PEOPLE, "Gruppen?"], READ],
      "/workspaces/w/einstellungen/uebersicht",
    ],
    [
      "canManageMembers",
      [[PEOPLE, "Mitglieder", "Gruppen?", "Zugriffe", "Agents"], READ],
      "/workspaces/w/mitglieder",
    ],
    [
      "canViewAudit",
      [[undefined, "Protokoll"], [PEOPLE, "Gruppen?"], READ],
      "/workspaces/w/protokoll",
    ],
    ["canManageGroups", [[PEOPLE, "Gruppen"], READ], "/workspaces/w/gruppen"],
    [
      "canManageRoles",
      [[PEOPLE, "Gruppen?", "Rollen"], READ],
      "/workspaces/w/rollen",
    ],
    [
      "canInspect",
      [[PEOPLE, "Gruppen?", "Persönliche Bereiche"], READ],
      "/workspaces/w/persoenliche-bereiche",
    ],
    [
      "canManageSettings",
      [
        [PEOPLE, "Gruppen?"],
        [
          SETTINGS,
          ...[
            "Allgemein",
            "Felder und Kataloge?",
            "Anweisungen",
            "Schutz vor Bots",
          ],
          "Export",
        ],
      ],
      "/workspaces/w/einstellungen",
    ],
    [
      "canManageCatalogs",
      [
        [PEOPLE, "Gruppen?"],
        [SETTINGS, "Felder und Kataloge", "Anweisungen?", "Export"],
      ],
      "/workspaces/w/felder",
    ],
  ])("lists with %s alone what it is for", (right, groups, start) => {
    expect(listed({ [right]: true })).toEqual(groups);
    expect(administrationStart(workspace({ [right]: true }))?.href).toBe(start);
  });

  it("leaves members and guests what they may read, and no administration", () => {
    // A guest differs in nothing that these pages ask for.
    for (const rights of [{ canCreate: true }, { hasShared: true }]) {
      expect(listed(rights)).toEqual([
        [PEOPLE, "Gruppen?"],
        [SETTINGS, "Felder und Kataloge?", "Anweisungen?", "Export?"],
      ]);
      expect(administrationStart(workspace(rights))).toBeUndefined();
    }
  });

  it("leads an owner to the overview first", () => {
    expect(
      administrationStart(workspace({ ...EVERY, canRename: true }))?.id,
    ).toBe("overview");
  });
});

describe("settingsFrame", () => {
  it("is around an area only for whoever may open it", () => {
    for (const [right, paths] of [
      ["canManageSettings", ["einstellungen", "einstellungen/bots"]],
      ["canViewUsage", ["einstellungen/uebersicht"]],
      ["canViewAudit", ["protokoll"]],
      ["canManageMembers", ["mitglieder", "zugriffe"]],
      ["canManageRoles", ["rollen", "rollen/r"]],
      ["canRename", ["einstellungen/freigaben"]],
      ["canInspect", ["persoenliche-bereiche/protokoll"]],
    ] as const) {
      for (const path of paths) {
        const address = `/workspaces/w/${path}`;
        const frame = settingsFrame(address, [workspace({ [right]: true })]);
        expect(frame?.isReadOnly, path).toBe(false);
        expect(settingsFrame(address, [workspace()]), path).toBeNull();
        // Nor for whoever has the right in another workspace.
        const other = workspace({ ...EVERY, id: "x", canRename: true });
        expect(settingsFrame(address, [workspace(), other]), path).toBeNull();
        expect(settingsFrame(address, [other]), path).toBeNull();
      }
    }
  });

  it("tells whether the shown area can only be read", () => {
    const isReadOnly = (path: string, rights: Partial<NavWorkspace>) =>
      settingsFrame(`/workspaces/w/${path}`, [workspace(rights)])?.isReadOnly;
    for (const path of [
      ...["gruppen", "gruppen/g", "felder", "kataloge", "kataloge/synonyme"],
      "einstellungen/export",
    ]) {
      expect(isReadOnly(path, {}), path).toBe(true);
      expect(isReadOnly(path, EVERY), path).toBe(false);
    }
    const groups = { canManageGroups: true };
    expect(isReadOnly("gruppen", groups)).toBe(false);
    expect(isReadOnly("felder", groups)).toBe(true);
    expect(isReadOnly("einstellungen/export", groups)).toBe(false);
  });

  it("lists the areas of the own account", () => {
    const list = [workspace()];
    expect(titles("/konto", list)).toEqual([
      "Profil",
      "Sicherheit",
      "Agents und Tokens",
      "Kalender",
      "Darstellung",
    ]);
    // The setup of the second factor keeps its address and belongs to the security area.
    const own = entriesOf(settingsFrame("/konto/zwei-faktor", list)!.groups);
    expect(currentSetting(own, "/konto/zwei-faktor")?.id).toBe("security");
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

  it("marks the area around the address", () => {
    const owner = workspace({ ...EVERY, canRename: true });
    for (const [path, title] of [
      ["einstellungen", "Allgemein"],
      ["einstellungen/export", "Export"],
      ["einstellungen/bots", "Schutz vor Bots"],
      ["einstellungen/uebersicht", "Übersicht"],
      ["einstellungen/freigaben", "Öffentliche Freigaben"],
      ["felder", "Felder und Kataloge"],
      ["kataloge", "Felder und Kataloge"],
      ["kataloge/status", "Felder und Kataloge"],
    ] as const) {
      expect(currentTitle(`/workspaces/w/${path}`, owner), path).toBe(title);
    }
  });
});

describe("INSTANCE_GROUPS", () => {
  it("leads to every area of the instance", () => {
    expect(INSTANCE_GROUPS.map((group) => group.map(named))).toEqual([
      ["Übersicht"],
      ["Workspaces", "Konten", "Speicher"],
      ["Protokoll", "Schutz der Anmeldung", "Virenscan"],
      ["Einstellungen"],
    ]);
  });

  it("marks the area around the address", () => {
    const current = (path: string) => {
      const found = currentSetting(INSTANCE_GROUPS.flat(), path);
      return found && named(found);
    };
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
  it("names what the account may not manage", () => {
    const names = (rights: Partial<NavWorkspace>) =>
      readableAreas(workspace(rights)).map(named);
    expect(names({})).toEqual([
      ...["Gruppen", "Felder und Kataloge", "Anweisungen", "Export"],
    ]);
    expect(names({ canManageMembers: true })).toEqual([
      "Gruppen",
      "Felder und Kataloge",
      "Anweisungen",
    ]);
    expect(names({ canManageGroups: true })).toEqual([
      ...["Felder und Kataloge", "Anweisungen"],
    ]);
    expect(names(EVERY)).toEqual([]);
  });
});
