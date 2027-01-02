// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { SubtaskNode } from "@/lib/tasks";
import { TaskCard } from "../board/card";
import type { ListTask } from "./list-data";
import { StatusChangeProvider } from "./status-change";
import { SubtaskArrow, SubtaskButton, SubtaskTree } from "./subtask-tree";
import { RowFold } from "./task-row-parts";
import type { ViewSource } from "./view-options";

afterEach(cleanup);

const node = (id: string, parentId: string, more = {}): SubtaskNode => ({
  id,
  shortId: `BAD-${id}`,
  parentId,
  title: `Titel ${id}`,
  status: "new",
  statusCategory: "open",
  version: 3,
  canEdit: true,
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

const source = {
  statuses: [
    { id: "new", name: "Offen", category: "open" },
    { id: "ok", name: "Erledigt", category: "done", isDefaultDone: true },
  ].map((status) => ({ ...status, active: true, listId: "l" })),
  labels: [],
  people: [],
} as unknown as ViewSource;

describe("parts in the list", () => {
  it("folds out every visible level and counts the hidden ones", () => {
    const below = [
      node("a", "main", { openSubtasks: 1, hiddenSubtasks: 1 }),
      node("b", "a", {
        status: "ok",
        statusCategory: "done",
        projectId: null,
        canEdit: false,
      }),
    ];
    const main = task({
      subtasks: [below[0]!],
      hiddenSubtasks: 1,
      openSubtasks: 2,
      below,
    });
    const { container } = render(
      <StatusChangeProvider projectId={{}}>
        <RowFold>
          <SubtaskArrow task={main} />
          <SubtaskButton task={main} />
          <SubtaskTree workspaceId="w" task={main} source={source} />
        </RowFold>
      </StatusChangeProvider>,
    );
    const counter = screen.getByRole("button", {
      name: "Unteraufgaben: 0 von 2 abgeschlossen (Haupt)",
    });
    const arrow = screen.getByRole("button", {
      name: "Unteraufgaben von Haupt anzeigen",
    });
    expect(counter.textContent).toBe("0 von 2");
    const parts = document.getElementById(
      arrow.getAttribute("aria-controls")!,
    )!;
    expect(parts).toHaveProperty("hidden", true);
    fireEvent.click(arrow);
    expect(parts).toHaveProperty("hidden", false);
    expect(arrow.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(counter);
    expect(parts).toHaveProperty("hidden", true);
    fireEvent.click(counter);

    expect(container.textContent).toContain("1 Unteraufgabe ohne Zugriff");
    expect(screen.getByText("Titel a").closest("a")).not.toBeNull();
    const check = screen.getByRole("checkbox", { name: "Erledigt: Titel a" });
    expect(Object.fromEntries(new FormData(check.closest("form")!))).toEqual({
      projectId: "p",
      taskId: "a",
      version: "3",
      status: "ok",
    });

    expect(screen.queryByRole("link", { name: "Titel b" })).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Unteraufgaben von Titel a anzeigen",
      }),
    );
    const inner = screen.getByText("Titel b");
    expect(inner.closest("a")).toBeNull();
    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(inner.closest("li")!.textContent).toContain("Status: Erledigt");
  });

  it("shows nothing for a task without parts", () => {
    const { container } = render(
      <>
        <SubtaskArrow task={task()} />
        <SubtaskButton task={task()} />
        <SubtaskTree workspaceId="w" task={task()} source={source} />
      </>,
    );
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
        />
      </ul>,
    ).container;

  it("shows progress and a visible parent", () => {
    const html = card(
      task({
        parent: {
          id: "up",
          shortId: "BAD-1",
          title: "Oben",
          statusCategory: "open",
        },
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
