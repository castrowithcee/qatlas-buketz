// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { OwnBase } from "@/lib/bases";
import type { OwnProject } from "@/lib/projects";
import { SharedAreas } from "../shared-areas";
import { PersonalBases } from "./personal-bases";
import { PersonalProjects } from "./personal-projects";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../actions", () => ({
  createOwnBaseAction: vi.fn(),
  createOwnProjectAction: vi.fn(),
}));
// The facts of a project come with modules that read on the server.
vi.mock("@/lib/db", () => ({}));

afterEach(cleanup);

const project: OwnProject = {
  id: "p",
  name: "Garten",
  code: "GAR",
  hidesShortIds: false,
  color: null,
  statusId: null,
  targetDate: null,
  archived: false,
  progress: { done: 1, total: 3 },
  version: 1,
  personalAreaId: "a",
  owner: { id: "u", name: "Anna" },
  canEdit: true,
  canManage: true,
};

const base: OwnBase = {
  id: "b",
  name: "Lesestoff",
  version: 1,
  archived: false,
  personalAreaId: "a",
  owner: { id: "u", name: "Anna" },
  canEdit: true,
  canManage: true,
  tables: [{ id: "t", name: "Bücher", description: "", version: 1 }],
  entryCount: 1,
};

it("lists the own bases, says when there are none and offers to create one", () => {
  const { rerender } = render(
    <PersonalBases workspaceId="w" bases={[base]} canCreate={false} />,
  );
  const table = screen.getByRole("table", { name: "Eigene Bases" });
  expect(table.textContent).toContain("1 Tabelle, 1 Eintrag");
  expect(
    screen.getByRole("button", { name: "Aktionen für Base Lesestoff" }),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Base" })).toBeNull();

  rerender(<PersonalBases workspaceId="w" bases={[]} canCreate />);
  expect(screen.getByText("Noch keine Bases.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Base" })).toBeTruthy();
});

it("lists the own projects with the archived ones apart", () => {
  render(
    <PersonalProjects
      workspaceId="w"
      projects={[project, { ...project, id: "q", archived: true }]}
      canCreate={false}
    />,
  );
  const table = screen.getByRole("table", { name: "Eigene Projekte" });
  expect(table.textContent).toContain("1 von 3");
  expect(table.textContent).toContain("Offen");
  expect(screen.getByText("Archiviert (1)")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Projekt" })).toBeNull();
});

it("names the owner of a shared project and base", () => {
  render(
    <SharedAreas
      workspaceId="w"
      areas={[]}
      projects={[project]}
      bases={[base]}
    />,
  );
  const shared = screen.getByRole("link", { name: /Lesestoff/ });
  expect(shared.textContent).toContain("von Anna");
  expect(shared.getAttribute("href")).toBe("/workspaces/w/bases/b");
  const link = screen.getByRole("link", { name: /Garten/ });
  expect(link.textContent).toContain("von Anna");
  expect(link.getAttribute("href")).toBe("/workspaces/w/projekte/p");
});
