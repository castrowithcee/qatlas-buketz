// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

describe("the quick add sheet of the list", () => {
  it("closes when the new task opens, but not for a new tab", async () => {
    render(<NewTaskButton {...props} />);
    fireEvent.click(screen.getByRole("link", { name: "Aufgabe" }));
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
