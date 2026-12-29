// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectHeader } from "./project-header";

const shown = vi.hoisted(() => ({ segments: [] as string[] }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/workspaces/w/projekte/p",
  useSelectedLayoutSegments: () => shown.segments,
}));
// The sidebar, whose parts the header shares, imports the actions of both places.
const actions = vi.hoisted(() => () => ({
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
}));
vi.mock("../actions", actions);
vi.mock("../../wissen/actions", actions);
vi.mock("./aufgaben/actions", () => ({}));

vi.mock("@/app/(app)/workspaces/[id]/bases/actions", () => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  shown.segments = [];
});

const header = (canManage: boolean, archived: boolean, add: boolean) =>
  render(
    <ProjectHeader
      workspaceId="w"
      project={{ id: "p", name: "Dach", version: 1, archived }}
      canManage={canManage}
      canAddPages={add}
      quickAdd={
        add
          ? { options: { required: [], assignees: [], priorities: [] } }
          : null
      }
    />,
  );
const items = () =>
  screen
    .getAllByRole("menuitem", { hidden: true })
    .map((item) => item.textContent);

describe("the header of a project", () => {
  it("offers a manager everything, and the main action", () => {
    header(true, false, true);
    expect(items()).toEqual([
      "Umbenennen",
      "Symbol ändern",
      "Personen einladen",
      "Einstellungen",
      "Exportieren",
      "Seiten importieren",
      "Link kopieren",
      "Beobachten",
      "Stummschalten",
      "Archivieren",
      "Löschen",
    ]);
    expect(screen.getByRole("link", { name: "Aufgabe" })).toBeTruthy();
    expect(screen.queryByText("Archiviert")).toBeNull();
  });

  it("offers a reader no change and marks an archived project", () => {
    header(false, true, false);
    expect(items()).toEqual([
      "Personen",
      "Anweisungen",
      "Exportieren",
      "Link kopieren",
      "Beobachten",
      "Stummschalten",
    ]);
    expect(screen.queryByRole("link", { name: "Aufgabe" })).toBeNull();
    expect(screen.getByText("Archiviert")).toBeTruthy();
  });

  it("adds pages in the documentation and leaves the heading to an open page", () => {
    shown.segments = ["dokumentation"];
    header(false, false, true);
    expect(screen.getByRole("heading", { name: "Dach" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Seite" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Aufgabe" })).toBeNull();
    cleanup();

    shown.segments = ["einstellungen", "personen"];
    header(true, false, true);
    expect(screen.queryByRole("link", { name: "Aufgabe" })).toBeNull();
    cleanup();

    shown.segments = ["dokumentation", "s"];
    header(false, false, true);
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.getAllByRole("link").map((l) => l.textContent)).toEqual([
      "Dach",
    ]);
  });

  it("leads back into the personal area from a project in one", () => {
    render(
      <ProjectHeader
        workspaceId="w"
        project={{ id: "p", name: "Dach", version: 1, archived: false }}
        canManage={false}
        canAddPages={false}
        quickAdd={null}
        personal={{
          href: "/area",
          own: false,
          ownerName: "Anna",
          rules: {
            sentences: ["Nur Anna und wen Anna einlädt."],
            notice: "Siehe Vereinbarung",
            logHref: null,
          },
        }}
      />,
    );
    expect(
      screen
        .getByRole("link", { name: "Persönlich von Anna" })
        .getAttribute("href"),
    ).toBe("/area");
    expect(
      screen.getByRole("link", { name: "Zurück zum persönlichen Bereich" }),
    ).toBeTruthy();
    expect(screen.getByText("Persönlich")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Was gilt hier?" }));
    const rules = screen.getByRole("dialog", { name: "Was gilt hier?" });
    expect(rules.textContent).toContain("Nur Anna und wen Anna einlädt.");
    expect(rules.textContent).toContain("Siehe Vereinbarung");
    expect(rules.querySelector("a")).toBeNull();
  });
});
