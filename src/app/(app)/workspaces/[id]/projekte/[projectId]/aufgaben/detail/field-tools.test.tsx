// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { offerUndo, UndoHost } from "@/app/_ui/undo";
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import type { FieldSetting, FieldSettings } from "./field-tools";
import { ValueList } from "./value-list";

const server = vi.hoisted(() => ({
  rename: vi.fn(),
  preview: vi.fn(),
  promote: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  move: vi.fn(),
  changeOption: vi.fn(),
}));
vi.mock("./field-setting-actions", () => ({
  renameFieldAction: server.rename,
  previewPromotionAction: server.preview,
  promoteFieldAction: server.promote,
  removeFieldAction: server.remove,
  restoreFieldAction: server.restore,
  showAlwaysAction: vi.fn(),
  detachFieldAction: vi.fn(),
  addValueAction: vi.fn(),
}));
vi.mock("../../einstellungen/felder/actions", () => ({
  moveFieldAction: server.move,
  changeOptionAction: server.changeOption,
  createOptionAction: vi.fn(),
}));
vi.mock("../../../../felder/actions", () => ({
  changeOptionAction: vi.fn(),
  createOptionAction: vi.fn(),
}));
vi.mock("../../../../felder/delete-actions", () => ({}));
vi.mock("./field-menu-actions", () => ({ addTaskFieldAction: vi.fn() }));
vi.mock("../actions", () => ({ saveValueAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  sessionStorage.clear();
  vi.resetAllMocks();
});

const task: EditedTask = {
  accountId: "account",
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  version: 1,
  values: { "field.1": ["a"], "field.2": ["x"], "field.3": ["y"] },
};
const controls: Control[] = [
  {
    name: "field.1",
    label: "Gewerk",
    kind: "choice",
    choices: [{ id: "a", name: "Elektirk" }],
    field: { id: "1", type: "single_select" },
  },
  {
    name: "field.2",
    label: "Notiz",
    kind: "text",
    field: { id: "2", type: "text" },
  },
  {
    name: "field.3",
    label: "Ort",
    kind: "text",
    field: { id: "3", type: "text" },
  },
];
const setting = (
  id: string,
  name: string,
  more: Partial<FieldSetting> = {},
): FieldSetting => ({
  id,
  name,
  type: "text",
  version: 4,
  options: [],
  ofWorkspace: false,
  define: true,
  promote: true,
  binding: { id: `b${id}`, version: 2, alwaysShown: false },
  settings: "/settings",
  ...more,
});
const gewerk = setting("1", "Gewerk", {
  type: "single_select",
  options: [
    {
      id: "a",
      name: "Elektirk",
      color: "red",
      icon: null,
      active: true,
      version: 7,
    },
  ],
});
const all: FieldSettings = {
  projectId: "p",
  project: "Umbau",
  // One that is not shown stands between the first two.
  order: ["b1", "hidden", "b2", "b3"],
  fields: {
    "field.1": gewerk,
    "field.2": setting("2", "Notiz"),
    "field.3": setting("3", "Ort"),
  },
};

const list = (settings: FieldSettings) => (
  <>
    <ValueList
      task={task}
      controls={controls}
      statuses={[]}
      timeZones={[]}
      settings={settings}
    />
    <UndoHost />
  </>
);

const button = (name: string) =>
  screen.queryByRole("button", { name: `Aktionen für ${name}` });
const itemsOf = (field: string) => [
  ...screen
    .getByRole("menu", { name: `Aktionen für ${field}`, hidden: true })
    .querySelectorAll('[role^="menuitem"]'),
];
const entries = (field: string) =>
  itemsOf(field).map((item) => item.textContent);
const choose = (field: string, entry: string) =>
  act(async () => {
    fireEvent.click(itemsOf(field).find((item) => item.textContent === entry)!);
  });
const click = (name: string) =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name, hidden: true }));
  });

describe("the menu of a field at a task", () => {
  it("offers only what the actor may do, and no menu without anything", () => {
    render(
      list({
        ...all,
        fields: {
          "field.1": setting("1", "Gewerk", {
            define: false,
            promote: false,
            settings: undefined,
          }),
          "field.2": setting("2", "Notiz", {
            ofWorkspace: true,
            promote: false,
            binding: undefined,
          }),
        },
      }),
    );
    expect(entries("Gewerk")).toEqual([
      "Immer anzeigen",
      "Aus dem Projekt nehmen",
    ]);
    expect(entries("Notiz")).toEqual([
      "Umbenennen",
      "Löschen",
      "In den Einstellungen öffnen",
    ]);
    expect(button("Ort")).toBeNull();
  });

  it("moves a field behind the neighbour of the project", async () => {
    server.move.mockResolvedValue(undefined);
    render(list(all));
    expect(entries("Gewerk")).not.toContain("Nach oben");
    await choose("Notiz", "Nach oben");
    const sent = () =>
      Object.fromEntries(server.move.mock.lastCall![0] as FormData);
    expect(sent()).toMatchObject({ bindingId: "b2", version: "2", after: "" });
    await choose("Notiz", "Nach unten");
    expect(sent()).toMatchObject({ bindingId: "b2", after: "b3" });
  });

  it("renames with the version of the conflict on the second try", async () => {
    server.rename
      .mockResolvedValueOnce({ message: "Inzwischen geändert.", version: 5 })
      .mockResolvedValueOnce(undefined);
    render(list(all));
    await choose("Notiz", "Umbenennen");
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Vermerk" },
    });
    await click("Umbenennen");
    expect(await screen.findByText("Inzwischen geändert.")).toBeTruthy();
    await click("Umbenennen");
    expect(server.rename.mock.calls).toEqual([
      ["w", "2", 4, "Vermerk"],
      ["w", "2", 5, "Vermerk"],
    ]);
  });

  it("corrects a value where the task is", async () => {
    render(list(all));
    await choose("Gewerk", "Werte bearbeiten");
    const name = screen.getByRole("textbox", { name: "Name von Elektirk" });
    fireEvent.change(name, { target: { value: "Elektrik" } });
    await act(async () => {
      fireEvent.keyDown(name, { key: "Enter" });
    });
    await waitFor(() => expect(server.changeOption).toHaveBeenCalled());
    expect(
      Object.fromEntries(server.changeOption.mock.lastCall![0] as FormData),
    ).toEqual({
      workspaceId: "w",
      fieldId: "1",
      optionId: "a",
      version: "7",
      name: "Elektrik",
    });
  });

  it("takes a field from the project and puts it back", async () => {
    const removed = { fieldId: "2", after: "b1" };
    server.remove.mockResolvedValue({ removed });
    render(list(all));
    await choose("Notiz", "Aus dem Projekt nehmen");
    expect(server.remove).toHaveBeenCalledWith("p", "b2", 2);
    await click("Rückgängig");
    expect(server.restore).toHaveBeenCalledWith("w", "p", removed);
    expect(
      await screen.findByText("„Notiz“ ist wieder in „Umbau“."),
    ).toBeTruthy();
  });

  it("says before confirming that the workspace has the name", async () => {
    server.preview.mockResolvedValue("Der Workspace hat schon ein Feld.");
    render(list(all));
    await choose("Notiz", "Als Standard für den Workspace");
    expect(
      await screen.findByText("Der Workspace hat schon ein Feld."),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", {
        name: "Zum Standard machen",
        hidden: true,
      }),
    ).toBeNull();
    expect(server.promote).not.toHaveBeenCalled();
  });
});
