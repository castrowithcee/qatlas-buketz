import { describe, expect, it } from "vitest";
import frame from "@/i18n/messages/de/frame.json";
import {
  barChoice,
  barEntries,
  currentEntry,
  navAreas,
  navEntries,
  workspaceHome,
  type NavEntry,
} from "./nav-entries";

const titleOf = ({ id }: NavEntry) => frame.nav[id].title;

const titles = (workspaceId: string | null, hasPersonal?: boolean) =>
  navEntries(workspaceId, hasPersonal).map(titleOf);

describe("the entry of the personal area", () => {
  it("is only there for who has one or may have one", () => {
    expect(titles("w")).not.toContain("Persönlicher Bereich");
    expect(titles(null, true)).not.toContain("Persönlicher Bereich");
    expect(titles("w", true).slice(-2)).toEqual([
      "Persönlicher Bereich",
      "Papierkorb",
    ]);
  });

  it("stays current inside an area", () => {
    const entry = navEntries("w", true).at(-2)!;
    expect(currentEntry(entry, "w", "/workspaces/w/persoenlich")).toBe("page");
    expect(
      currentEntry(entry, "w", "/workspaces/w/persoenlich/p/seiten/s"),
    ).toBe("true");
  });
});

describe("shared pages", () => {
  const nothing = { id: "w", projects: [], teamspaces: [], bases: [] };

  it("belong to the knowledge", () => {
    const entry = navEntries("w").find((entry) => titleOf(entry) === "Wissen")!;
    expect(currentEntry(entry, "w", "/workspaces/w/geteilt/s")).toBe("true");
  });

  it("are where the workspace begins for who has nothing else there", () => {
    expect(workspaceHome({ ...nothing, hasShared: true })).toBe(
      "/workspaces/w/geteilt",
    );
    expect(workspaceHome(nothing)).toBe("/workspaces/w/projekte");
    const base = {
      id: "b",
      name: "Lager",
      version: 1,
      canManage: false,
      canEdit: false,
      tables: [],
    };
    expect(workspaceHome({ ...nothing, bases: [base], hasShared: true })).toBe(
      "/workspaces/w/projekte",
    );
  });
});

describe("a project or base in a personal area", () => {
  it("marks the personal area, not those of the team", () => {
    const entries = navEntries("w", true);
    const marked = (path: string) =>
      entries
        .filter((entry) => currentEntry(entry, "w", path, ["own"]))
        .map(titleOf);
    expect(marked("/workspaces/w/projekte/own/einstellungen")).toEqual([
      "Persönlicher Bereich",
    ]);
    expect(marked("/workspaces/w/bases/own/tabellen/t")).toEqual([
      "Persönlicher Bereich",
    ]);
    expect(marked("/workspaces/w/projekte/team")).toEqual(["Projekte"]);
    expect(marked("/workspaces/w/bases/team")).toEqual(["Bases"]);
  });
});

describe("the boards of the workspace", () => {
  it("are an area of their own in front of the files", () => {
    expect(titles("w").slice(-4, -1)).toEqual(["Bases", "Boards", "Dateien"]);
    expect(titles(null)).not.toContain("Boards");
  });

  it("take no board of a place for theirs", () => {
    const entries = navEntries("w");
    const marked = (path: string) =>
      entries.filter((entry) => currentEntry(entry, "w", path)).map(titleOf);
    expect(marked("/workspaces/w/boards/b")).toEqual(["Boards"]);
    expect(marked("/workspaces/w/projekte/p/boards/b")).toEqual(["Projekte"]);
  });
});

describe("the chat", () => {
  it("follows the own tasks and takes the place of the search in the bar of a phone", () => {
    expect(titles("w").slice(0, 4)).toEqual([
      "Suchen",
      "Hinweise",
      "Meine Aufgaben",
      "Chat",
    ]);
    expect(titles(null)).not.toContain("Chat");
    const inBar = navEntries("w")
      .filter(({ bar }) => bar !== undefined)
      .sort((a, b) => a.bar! - b.bar!);
    expect(inBar.map(titleOf)).toEqual([
      "Meine Aufgaben",
      "Projekte",
      "Wissen",
      "Chat",
      "Bases",
    ]);
    const entry = navEntries("w").find((entry) => titleOf(entry) === "Chat")!;
    expect(currentEntry(entry, "w", "/workspaces/w/chat/c")).toBe("true");
  });
});

describe("the areas", () => {
  it("stand in the head of the frame and nowhere in the sidebar", () => {
    const areas = navAreas("w");
    expect(areas.map(titleOf)).toEqual([
      "Projekte",
      "Wissen",
      "Bases",
      "Boards",
      "Dateien",
    ]);
    expect(new Set(areas.map(({ area }) => area)).size).toBe(areas.length);
    for (const entry of navEntries("w", true)) {
      expect(!!entry.section, entry.id).toBe(!entry.area);
    }
    expect(navAreas(null).map(titleOf)).toEqual(["Projekte", "Wissen"]);
  });
});

describe("the bar of a phone", () => {
  const byDefault = ["tasks", "projects", "knowledge", "chat", "bases"];
  const inBar = (...args: Parameters<typeof barEntries>) =>
    barEntries(...args).map((entry) => entry.barName);

  it("is the default without a choice, and with one of unknown names alone", () => {
    expect(barChoice([])).toEqual(byDefault);
    expect(barChoice(["gone"])).toEqual(byDefault);
    expect(barChoice(["gone", "boards", "search"])).toEqual([
      "boards",
      "search",
    ]);
  });

  it("closes up where the account has none of a chosen area", () => {
    const kept = ["boards", "personal", "files"];
    expect(inBar(kept, "w", true)).toEqual(kept);
    expect(inBar(kept, "w")).toEqual(["boards", "files"]);
  });

  it("is never empty", () => {
    expect(inBar(["personal"], "w")).toEqual(byDefault);
    expect(inBar(["boards"], null)).toEqual(["projects", "knowledge"]);
  });
});
