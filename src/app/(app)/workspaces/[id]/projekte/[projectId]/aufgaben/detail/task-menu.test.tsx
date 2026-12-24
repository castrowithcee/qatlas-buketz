// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Sheet } from "@/app/_ui/sheet";
import type { TaskAction } from "./task-actions";
import { TaskMenu } from "./task-menu";
import { TaskStand } from "./task-stand";

vi.mock("../../einstellungen/papierkorb/actions", () => ({}));
vi.mock("@/app/_ui/watch-actions", () => ({}));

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
  danger: true,
  allowed: ({ canEdit }) => canEdit,
  Run: () => null,
};

describe("TaskMenu", () => {
  const entries = () =>
    screen
      .getAllByRole("menuitem", { hidden: true })
      .map((item) => item.textContent);

  it("offers watching to everybody and the rest to whoever may", () => {
    render(<TaskMenu {...task} canEdit={false} actions={[action]} />);
    expect(entries()).toEqual(["Beobachten", "Stummschalten"]);
    cleanup();
    render(<TaskMenu {...task} canEdit actions={[action]} />);
    expect(entries()).toEqual(["Beobachten", "Stummschalten", "Löschen"]);
  });

  it("stands in the head of a sheet, and not for a deleted task", () => {
    const sheet = (found: boolean) => (
      <Sheet title="Aufgabe" onClose={() => {}}>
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
      </Sheet>
    );
    const { rerender } = render(sheet(true));
    const button = screen.getByRole("button", { name: "Aktionen" });
    expect(button.closest("header")).toBeTruthy();
    rerender(sheet(false));
    expect(screen.queryByRole("button", { name: "Aktionen" })).toBeNull();
  });
});
