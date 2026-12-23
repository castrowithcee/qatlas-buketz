// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectHeader } from "./project-header";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/workspaces/w/projekte/p",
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

afterEach(cleanup);

const header = (canManage: boolean, archived: boolean, add: boolean) =>
  render(
    <ProjectHeader
      workspaceId="w"
      project={{ id: "p", name: "Dach", version: 1, archived }}
      canManage={canManage}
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
      "Personen einladen",
      "Link kopieren",
      "Einstellungen",
      "Archivieren",
    ]);
    expect(screen.getByRole("link", { name: "Aufgabe" })).toBeTruthy();
    expect(screen.queryByText("Archiviert")).toBeNull();
  });

  it("offers a reader no change and marks an archived project", () => {
    header(false, true, false);
    expect(items()).toEqual(["Link kopieren", "Einstellungen"]);
    expect(screen.queryByRole("link", { name: "Aufgabe" })).toBeNull();
    expect(screen.getByText("Archiviert")).toBeTruthy();
  });
});
