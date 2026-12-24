// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ItemSheet } from "@/app/_ui/item-view";
import type { TaskAction } from "./task-actions";
import { TaskMenu } from "./task-menu";
import { TaskStand } from "./task-stand";

vi.mock("../../einstellungen/papierkorb/actions", () => ({}));

afterEach(cleanup);

const task = {
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  version: 1,
  title: "Titel",
};
const action: TaskAction = {
  id: "delete",
  label: "Löschen",
  allowed: ({ canEdit }) => canEdit,
  Run: () => null,
};

describe("TaskMenu", () => {
  it("appears only with an entry the account may use", () => {
    render(<TaskMenu {...task} canEdit actions={[]} />);
    render(<TaskMenu {...task} canEdit={false} actions={[action]} />);
    expect(screen.queryByRole("button")).toBeNull();
    render(<TaskMenu {...task} canEdit actions={[action]} />);
    expect(screen.getByRole("button", { name: "Aktionen" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { hidden: true }).textContent).toBe(
      "Löschen",
    );
  });

  it("stands in the head of the task, and not for a deleted task", () => {
    const sheet = (found: boolean) => (
      <ItemSheet title="Aufgabe" head={null} onClose={() => {}}>
        <TaskStand
          accountId="a"
          projectId="p"
          taskId="t"
          found={found}
          controls={[]}
          trash={found ? null : { version: 2 }}
        >
          {found && <TaskMenu {...task} canEdit actions={[action]} />}
        </TaskStand>
      </ItemSheet>
    );
    const { rerender } = render(sheet(true));
    const button = screen.getByRole("button", { name: "Aktionen" });
    expect(button.closest("header")).toBeTruthy();
    rerender(sheet(false));
    expect(screen.queryByRole("button", { name: "Aktionen" })).toBeNull();
  });
});
