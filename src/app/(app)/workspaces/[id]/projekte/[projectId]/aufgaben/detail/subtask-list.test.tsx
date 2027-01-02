// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addSubtaskAction, type AddSubtaskAnswer } from "../subtask-actions";
import { subtaskProgress } from "../subtask-info";
import { SubtaskList } from "./subtask-list";

vi.mock("../actions", () => ({ setStatusAction: vi.fn() }));
vi.mock("../dependency-actions", () => ({ searchTasksAction: vi.fn() }));
vi.mock("../subtask-actions", () => ({
  addSubtaskAction: vi.fn(),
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

  it("empties the field at once and adds what is typed meanwhile", async () => {
    show(true);
    const input = screen.getByLabelText<HTMLInputElement>("Neue Unteraufgabe");
    const answers: ((said: AddSubtaskAnswer) => void)[] = [];
    vi.mocked(addSubtaskAction).mockImplementation(
      () => new Promise((done) => answers.push(done)),
    );
    for (const title of ["Eins", "Zwei", "Drei"]) {
      fireEvent.change(input, { target: { value: title } });
      fireEvent.submit(input.form!);
      expect(input.value).toBe("");
    }
    fireEvent.change(input, { target: { value: "Vier" } });
    const refuse = (title: string) => ({
      ...{ status: "refused" as const, title, message: "Abgelehnt." },
    });
    await act(async () => answers[0]!(refuse("Eins")));
    await act(async () =>
      answers[1]!({ status: "added", taskId: "n", title: "Zwei" }),
    );
    await act(async () => answers[2]!(refuse("Drei")));
    // None is lost: neither what is typed nor what was refused.
    expect(input.value).toBe("Vier");
    const told = () =>
      screen.queryAllByRole("alert").map(({ textContent }) => textContent);
    expect(told()).toEqual([
      "„Eins“ nicht angelegt. Abgelehnt.",
      "„Drei“ nicht angelegt. Abgelehnt.",
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "„Eins“ erneut anlegen" }),
    );
    expect(vi.mocked(addSubtaskAction).mock.lastCall![1].get("title")).toBe(
      "Eins",
    );
    fireEvent.click(screen.getByRole("button", { name: "„Drei“ verwerfen" }));
    await act(async () =>
      answers[3]!({ status: "added", taskId: "m", title: "Eins" }),
    );
    expect(told()).toEqual([]);
  });
});
