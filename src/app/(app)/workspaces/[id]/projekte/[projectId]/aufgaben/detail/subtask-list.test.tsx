// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subtaskProgress } from "../subtask-info";
import { SubtaskList } from "./subtask-list";

vi.mock("../actions", () => ({ setStatusAction: vi.fn() }));
vi.mock("../dependency-actions", () => ({ searchTasksAction: vi.fn() }));
vi.mock("../subtask-actions", () => ({
  addSubtaskAction: vi.fn(async (_previous: unknown, form: FormData) =>
    form.get("title") === "Nein"
      ? { status: "refused", title: "Nein", message: "Abgelehnt." }
      : { status: "added", taskId: "n", title: form.get("title") },
  ),
  changeParentAction: vi.fn(),
}));

afterEach(cleanup);

const counts = {
  subtasks: [
    {
      id: "a",
      shortId: "BAD-1",
      title: "Fliesen",
      statusCategory: "done" as const,
    },
    {
      id: "b",
      shortId: "BAD-2",
      title: "Fugen",
      statusCategory: "open" as const,
    },
  ],
  hiddenSubtasks: 3,
  openSubtasks: 2,
};
const show = (canEdit: boolean, done = false) =>
  render(
    <SubtaskList
      target={{ workspaceId: "w", projectId: "p", taskId: "t" }}
      version={1}
      done={done}
      counts={counts}
      entries={counts.subtasks.map((task) => ({
        ...task,
        href: `/${task.id}`,
        check: canEdit ? { projectId: "p", version: 1, nextStatus: "s" } : null,
      }))}
      parentId={null}
      hasParent={false}
      canEdit={canEdit}
    />,
  );
const add = async (title: string) => {
  const input = screen.getByLabelText<HTMLInputElement>("Neue Unteraufgabe");
  fireEvent.change(input, { target: { value: title } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
  });
  return input;
};

describe("SubtaskList", () => {
  it("counts hidden tasks in the progress and shows a reader no input", () => {
    expect(subtaskProgress(counts)).toBe("3 von 5");
    const { container } = show(false);
    expect(screen.getByText("3 von 5 abgeschlossen")).toBeTruthy();
    expect(screen.getByText("3 Unteraufgaben ohne Zugriff")).toBeTruthy();
    expect(
      container.querySelector(
        "form, input, button:not([data-tip='Nummer kopieren'])",
      ),
    ).toBeNull();
  });

  it("names the open parts of a done task and offers to tick them off", () => {
    show(true, true);
    expect(
      screen.getByText("2 Unteraufgaben sind noch offen, ihr Status bleibt."),
    ).toBeTruthy();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("empties the field once added and keeps the title when refused", async () => {
    show(true);
    expect((await add("Silikon")).value).toBe("");
    expect((await add("Nein")).value).toBe("Nein");
    expect(screen.getByRole("alert").textContent).toContain("Abgelehnt.");
  });
});
