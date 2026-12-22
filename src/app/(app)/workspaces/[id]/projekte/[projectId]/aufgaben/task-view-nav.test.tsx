// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectPath } from "@/lib/auth/routes";
import { TaskViewNav } from "./task-view-nav";

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/projekte/p/board",
}));

afterEach(cleanup);

describe("TaskViewNav", () => {
  it("offers no choice while there is only the list", () => {
    const { container } = render(<TaskViewNav workspaceId="w" projectId="p" />);
    expect(container.innerHTML).toBe("");
  });

  it("appears with a second entry and marks the current view", () => {
    render(
      <TaskViewNav
        workspaceId="w"
        projectId="p"
        views={[
          { title: "Liste", path: projectPath },
          { title: "Board", path: (w, p) => `${projectPath(w, p)}/board` },
        ]}
      />,
    );
    const current = (name: string) =>
      screen.getByRole("link", { name }).getAttribute("aria-current");
    expect(current("Board")).toBe("page");
    expect(current("Liste")).toBeNull();
  });
});
