// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { NewMyTask } from "./new-my-task";

const actions = vi.hoisted(() => ({
  addMyTaskAction: vi.fn(async () => null),
  myTaskFormAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("../projekte/[projectId]/aufgaben/actions", () => ({
  quickAddAction: vi.fn(),
}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const projects = [
  { id: "a", name: "Alpha" },
  { id: "b", name: "Beta" },
];
const form = {
  status: "ok",
  options: { required: [], priorities: [] },
  sections: [],
};

it("asks for the project, then for the task without an assignee", async () => {
  actions.myTaskFormAction.mockResolvedValueOnce({ status: "refused" });
  actions.myTaskFormAction.mockResolvedValue(form);
  const view = render(<NewMyTask workspaceId="w" projects={projects} />);
  fireEvent.click(screen.getByRole("button", { name: "Aufgabe" }));
  expect(screen.queryByLabelText("Titel")).toBeNull();
  const choose = (name: string) =>
    fireEvent.click(screen.getByRole("menuitemradio", { name, hidden: true }));
  choose("Alpha");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "keine Aufgabe anlegen",
  );
  choose("Beta");
  const title = await screen.findByLabelText("Titel");
  expect(actions.myTaskFormAction).toHaveBeenLastCalledWith(
    "w",
    "b",
    undefined,
  );
  // An effect gives it the focus, after it is there.
  await vi.waitFor(() => expect(document.activeElement).toBe(title));
  expect(screen.queryByLabelText("Zuständig")).toBeNull();
  fireEvent.change(title, { target: { value: "Neu" } });
  choose("Alpha");
  const kept = await screen.findByDisplayValue("Neu");
  expect(actions.myTaskFormAction).toHaveBeenLastCalledWith(
    "w",
    "a",
    undefined,
  );
  fireEvent.submit(kept.closest("form")!);
  await vi.waitFor(() => expect(actions.addMyTaskAction).toHaveBeenCalled());

  // The project is lost or archived meanwhile.
  view.rerender(<NewMyTask workspaceId="w" projects={[projects[1]!]} />);
  expect(screen.queryByLabelText("Titel")).toBeNull();
});
