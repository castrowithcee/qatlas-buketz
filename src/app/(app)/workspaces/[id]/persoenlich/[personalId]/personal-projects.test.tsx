// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { OwnProject } from "@/lib/projects";
import { SharedAreas } from "../shared-areas";
import { PersonalProjects } from "./personal-projects";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../actions", () => ({ createOwnProjectAction: vi.fn() }));
// The facts of a project come with modules that read on the server.
vi.mock("@/lib/db", () => ({}));

afterEach(cleanup);

const project: OwnProject = {
  id: "p",
  name: "Garten",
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

it("names the owner of a shared project", () => {
  render(<SharedAreas workspaceId="w" areas={[]} projects={[project]} />);
  const link = screen.getByRole("link", { name: /Garten/ });
  expect(link.textContent).toContain("von Anna");
  expect(link.getAttribute("href")).toBe("/workspaces/w/projekte/p");
});
