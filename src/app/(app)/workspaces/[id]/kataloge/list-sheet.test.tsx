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
  deleteCatalogEntryAction,
  editForProjectAction,
} from "./actions";
import { ListSheet, type ManagedList } from "./list-sheet";
import { selectOf } from "@/app/_ui/select-test";
import { UndoHost } from "@/app/_ui/undo";

vi.mock("./actions", () => ({
  createCatalogEntryAction: vi.fn(),
  changeCatalogEntryAction: vi.fn(),
  deleteCatalogEntryAction: vi.fn(),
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

describe("deleting an entry", () => {
  const status = (id: string, name: string, more = {}) => ({
    ...{ id, name, active: true, version: 3, listId: "shared" },
    ...{ category: "open" as const, color: "gray" as const },
    ...more,
  });
  const entries = [status("a", "Offen"), status("b", "Review")];
  const used = {
    used: { tasks: 2, replacements: [{ id: "a", name: "Offen" }] },
  };
  const own = { id: "own", isOwn: true, all: false };
  const remove = (name: string) =>
    act(async () => {
      fireEvent.click(
        within(
          screen.getByRole("menu", { name: `Aktionen für ${name}` }),
        ).getByRole("menuitem", { name: "Löschen" }),
      );
    });
  const sheet = () =>
    screen.queryByRole("dialog", { name: "„Review“ löschen" });
  const choose = (value: string) =>
    fireEvent.change(
      selectOf(
        within(sheet()!).getByRole("combobox", { name: "Ersetzen durch" }),
      ),
      { target: { value } },
    );
  const press = (name: string) =>
    act(async () => {
      fireEvent.click(within(sheet()!).getByRole("button", { name }));
    });

  it("asks nothing more when no task has it", async () => {
    show(list({ entries, ...own }));
    await remove("Review");
    expect(sent(deleteCatalogEntryAction)).toEqual({
      ...{ workspaceId: "w", catalog: "statuses", listId: "own" },
      ...{ entryId: "b", version: "3" },
    });
    expect(sheet()).toBeNull();
  });

  it("asks whom it is for first, and then what the tasks get", async () => {
    vi.mocked(deleteCatalogEntryAction)
      .mockResolvedValueOnce(used)
      .mockResolvedValueOnce({ message: "Inzwischen geändert.", version: 4 })
      .mockResolvedValueOnce(undefined);
    show(list({ entries }));
    await remove("Review");
    expect(deleteCatalogEntryAction).not.toHaveBeenCalled();
    await answer("Nur für dieses Projekt");
    expect(sheet()!.textContent).toContain("2 Aufgaben haben diesen Status.");
    choose("a");
    await press("Löschen");
    const form = {
      ...{ projectId: "p", taskId: "t", entryId: "b" },
      ...{ confirmed: "on", replaceWith: "a" },
    };
    expect(sent(deleteCatalogEntryAction)).toMatchObject(form);
    expect(within(sheet()!).getByRole("alert").textContent).toContain(
      "Inzwischen geändert.",
    );
    await press("Löschen");
    expect(sent(deleteCatalogEntryAction)).toMatchObject({
      ...form,
      version: "4",
    });
    expect(question()).toBeNull();
    expect(sheet()).toBeNull();
  });

  it("keeps it at its tasks without a replacement", async () => {
    vi.mocked(deleteCatalogEntryAction)
      .mockResolvedValueOnce(used)
      .mockResolvedValueOnce({ isKept: true });
    render(<UndoHost />);
    show(list({ entries, ...own }));
    await remove("Review");
    await press("Deaktivieren");
    expect(sent(deleteCatalogEntryAction)).toMatchObject({
      ...{ confirmed: "on", replaceWith: "" },
    });
    expect(sheet()).toBeNull();
    expect(screen.queryByText(/wird noch verwendet/)).toBeNull();
  });

  it("says that something else still uses it, but not what", async () => {
    vi.mocked(deleteCatalogEntryAction).mockResolvedValue({ isKept: true });
    render(<UndoHost />);
    show(list({ entries, ...own }));
    await remove("Review");
    expect(
      screen.getByText(/„Review“ wird noch verwendet, etwa in einer Regel/),
    ).toBeTruthy();
  });
});
