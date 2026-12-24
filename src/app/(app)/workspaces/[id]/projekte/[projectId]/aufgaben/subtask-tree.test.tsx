// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SubtaskNode } from "@/lib/tasks";
import { TaskCard } from "../board/card";
import type { ListTask } from "./list-data";
import { SubtaskTree } from "./subtask-tree";
import type { ViewSource } from "./view-options";

afterEach(cleanup);

const node = (id: string, parentId: string, more = {}): SubtaskNode => ({
  id,
  parentId,
  title: `Titel ${id}`,
  statusCategory: "open",
  projectId: "p",
  hiddenSubtasks: 0,
  openSubtasks: 0,
  ...more,
});
const task = (more: Partial<ListTask> = {}) =>
  ({
    id: "main",
    title: "Haupt",
    status: "open",
    statusCategory: "open",
    version: 1,
    priority: "none",
    labels: [],
    assignee: null,
    deadline: null,
    parent: null,
    hiddenParent: false,
    subtasks: [],
    hiddenSubtasks: 0,
    openSubtasks: 0,
    ...more,
  }) as ListTask;

describe("parts in the list", () => {
  it("folds out every visible level and counts the hidden ones", () => {
    const below = [
      node("a", "main", { openSubtasks: 1 }),
      node("b", "a", { statusCategory: "done", projectId: null }),
    ];
    const { container } = render(
      <SubtaskTree
        workspaceId="w"
        task={task({
          subtasks: [below[0]!],
          hiddenSubtasks: 1,
          openSubtasks: 2,
          below,
        })}
      />,
    );
    expect(container.querySelectorAll("details")).toHaveLength(2);
    expect(container.querySelector("details")!.open).toBe(false);
    expect(container.textContent).toContain("0 von 2 abgeschlossen");
    expect(container.textContent).toContain("1 Unteraufgabe ohne Zugriff");
    expect(screen.getByText("Titel a").closest("a")).not.toBeNull();
    expect(screen.getByText("Titel b (abgeschlossen)").closest("a")).toBeNull();
  });

  it("shows nothing for a task without parts", () => {
    const { container } = render(<SubtaskTree workspaceId="w" task={task()} />);
    expect(container.innerHTML).toBe("");
  });
});

describe("a card", () => {
  const card = (one: ListTask) =>
    render(
      <ul>
        <TaskCard
          place={{
            workspaceId: "w",
            path: "/workspaces/w/projekte/p",
            projectId: "p",
            projects: { p: { canEdit: false, members: [] } },
            moveProjects: [],
          }}
          task={one}
          source={
            { statuses: [], labels: [], people: [] } as unknown as ViewSource
          }
          columns="status"
        />
      </ul>,
    ).container;

  it("shows progress and a visible parent", () => {
    const html = card(
      task({
        parent: { id: "up", title: "Oben", statusCategory: "open" },
        parentProjectId: "q",
        hiddenSubtasks: 2,
        openSubtasks: 1,
      }),
    );
    expect(html.textContent).toContain("1 von 2 abgeschlossen");
    expect(screen.getByText("Oben").getAttribute("href")).toContain("up");
  });

  it("names a hidden parent only as a hint", () => {
    expect(card(task({ hiddenParent: true })).textContent).toContain(
      "Hauptaufgabe ohne Zugriff",
    );
  });
});
