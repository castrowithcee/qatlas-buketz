// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectBoardPath, projectPath } from "@/lib/auth/routes";
import { TaskViewNav } from "./task-view-nav";

// A task that lies over the view is what the address names.
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/projekte/p/aufgaben/t",
}));

afterEach(cleanup);

describe("TaskViewNav", () => {
  it("offers no choice while there is only the list", () => {
    const { container } = render(
      <TaskViewNav
        workspaceId="w"
        projectId="p"
        current={projectPath}
        query=""
        views={[{ title: "Liste", path: projectPath }]}
      />,
    );
    expect(container.innerHTML).toBe("");
  });

  it("marks the shown view and takes the display options along", () => {
    render(
      <TaskViewNav
        workspaceId="w"
        projectId="p"
        current={projectBoardPath}
        query="?zustaendig=ich"
      />,
    );
    const current = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("aria-current");
    expect(current("Board")).toBe("page");
    expect(current("Liste")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Liste" }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte/p?zustaendig=ich");
  });
});
