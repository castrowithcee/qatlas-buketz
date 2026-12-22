// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddTask, AddTaskProvider } from "../board/add-task";
import { NewTaskButton } from "./new-task-button";

vi.mock("./actions", () => ({
  quickAddAction: async () => ({
    attempt: 1,
    tone: "success",
    message: "Angelegt.",
    values: {},
    taskId: "t",
  }),
}));

const props = {
  workspaceId: "w",
  projectId: "p",
  options: { required: [], assignees: [], priorities: [] },
};

afterEach(cleanup);

describe.each([
  ["list", <NewTaskButton key="list" {...props} />, "Neue Aufgabe"],
  [
    "board",
    <AddTaskProvider key="board" {...props}>
      <AddTask
        workspaceId="w"
        projectId="p"
        place={{ name: "Offen", section: null }}
      />
    </AddTaskProvider>,
    "Aufgabe hinzufügen: Offen",
  ],
  [
    "board by status",
    <AddTaskProvider key="status" {...props}>
      <AddTask
        workspaceId="w"
        projectId="p"
        place={{ name: "Offen", status: "s" }}
      />
    </AddTaskProvider>,
    "Aufgabe hinzufügen: Offen",
  ],
])("the quick add sheet of the %s", (_, view, trigger) => {
  it("closes when the new task opens, but not for a new tab", async () => {
    render(view);
    fireEvent.click(screen.getByRole("link", { name: trigger }));
    fireEvent.change(screen.getByLabelText("Titel"), {
      target: { value: "Neu" },
    });
    fireEvent.submit(screen.getByLabelText("Titel").closest("form")!);
    const link = await screen.findByRole("link", { name: "Aufgabe öffnen" });
    fireEvent.click(link, { ctrlKey: true });
    expect(screen.queryByRole("dialog")).not.toBeNull();
    fireEvent.click(link);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
