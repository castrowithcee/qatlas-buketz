// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeCatalogEntryAction,
  createCatalogEntryAction,
  editForProjectAction,
} from "./actions";
import { ListSheet, type ManagedList } from "./list-sheet";

vi.mock("./actions", () => ({
  createCatalogEntryAction: vi.fn(),
  changeCatalogEntryAction: vi.fn(),
  editForProjectAction: vi.fn(),
}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const list = (more: Partial<ManagedList> = {}): ManagedList => ({
  catalog: "statuses",
  id: "shared",
  isOwn: false,
  all: true,
  project: { id: "p", name: "Umbau" },
  entries: [
    {
      ...{ id: "a", name: "Offen", active: true, version: 3, listId: "shared" },
      ...{ category: "open", color: "gray", isDefaultDone: false },
    },
  ],
  ...more,
});
const show = (its: ManagedList) =>
  render(
    <ListSheet
      workspaceId="w"
      taskId="t"
      list={its}
      startAdding
      onClose={vi.fn()}
    />,
  );
const name = () =>
  screen.getByRole<HTMLInputElement>("textbox", {
    name: "Name des neuen Eintrags",
  });
const add = (text: string) =>
  act(async () => {
    fireEvent.change(name(), { target: { value: text } });
    fireEvent.submit(name().form!);
  });
const question = () =>
  screen.queryByRole("dialog", { name: "Für wen gilt die Änderung?" });
const answer = (text: string) =>
  act(async () => {
    fireEvent.click(within(question()!).getByRole("button", { name: text }));
  });
const sent = (action: (form: FormData) => unknown) =>
  Object.fromEntries(vi.mocked(action).mock.lastCall![0] as FormData);
const review = {
  ...{ workspaceId: "w", catalog: "statuses", listId: "shared" },
  ...{ name: "Review", category: "open", color: "gray" },
};

describe("a list that several projects can use", () => {
  it("asks once whom the changes are for", async () => {
    show(list());
    await add("Review");
    expect(createCatalogEntryAction).not.toHaveBeenCalled();
    await answer("Für alle Projekte");
    expect(sent(createCatalogEntryAction)).toEqual(review);
    await add("Abnahme");
    expect(question()).toBeNull();
    expect(createCatalogEntryAction).toHaveBeenCalledTimes(2);
    expect(editForProjectAction).not.toHaveBeenCalled();
  });

  it("changes it for the project of the task alone", async () => {
    show(list());
    await add("Review");
    await answer("Nur für dieses Projekt");
    expect(sent(editForProjectAction)).toEqual({
      ...review,
      ...{ projectId: "p", taskId: "t" },
    });
    expect(createCatalogEntryAction).not.toHaveBeenCalled();
  });

  it("does nothing without an answer and keeps what was typed", async () => {
    show(list());
    await add("Review");
    await answer("Abbrechen");
    expect(screen.getByRole("alert").textContent).toBe("Nichts hinzugefügt.");
    expect(name().value).toBe("Review");
    expect(createCatalogEntryAction).not.toHaveBeenCalled();
    expect(editForProjectAction).not.toHaveBeenCalled();
  });

  it.each([
    ["the project", { all: false }, editForProjectAction],
    ["all", { project: null }, createCatalogEntryAction],
  ])("does not ask who may only change it for %s", async (_, more, action) => {
    show(list(more));
    await add("Review");
    expect(question()).toBeNull();
    expect(action).toHaveBeenCalledTimes(1);
  });
});

it("changes an own list at once", async () => {
  show(list({ id: "own", isOwn: true, all: false }));
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Pink" }));
  });
  expect(sent(changeCatalogEntryAction)).toMatchObject({
    ...{ entryId: "a", version: "3", color: "pink" },
  });
  expect(editForProjectAction).not.toHaveBeenCalled();
  expect(screen.getByText("Eigene Liste von „Umbau“.")).toBeTruthy();
});
