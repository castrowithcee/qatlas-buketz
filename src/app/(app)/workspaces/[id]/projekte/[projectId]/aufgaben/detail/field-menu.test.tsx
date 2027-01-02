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
import type { Control } from "../values";
import type { EditedTask } from "./edited-task";
import type { FieldTargetProject } from "./field-menu";
import { ValueList } from "./value-list";

const server = vi.hoisted(() => ({ add: vi.fn(), save: vi.fn() }));
vi.mock("./field-menu-actions", () => ({ addTaskFieldAction: server.add }));
vi.mock("../actions", () => ({ saveValueAction: server.save }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
  globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS;
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  server.add.mockReset();
});

const task: EditedTask = {
  accountId: "account",
  workspaceId: "w",
  projectId: "p",
  taskId: "t",
  version: 1,
  values: { "field.1": [], "field.2": [] },
};
const note: Control = {
  name: "field.1",
  label: "Notiz",
  kind: "text",
  field: { id: "1", type: "text" },
};
const made: Control = {
  name: "field.2",
  label: "Aufwand",
  kind: "number",
  field: { id: "2", type: "number" },
};
const project: FieldTargetProject = {
  id: "p",
  name: "Umbau",
  adoptable: [{ id: "9", name: "Kunde", type: "text", own: false }],
};
const list = (controls: Control[], adding: FieldTargetProject[] = []) => (
  <ValueList
    task={task}
    controls={controls}
    statuses={[]}
    timeZones={[]}
    adding={adding}
  />
);
const names = () =>
  screen
    .getAllByRole("option", { hidden: true })
    .map((option) => option.textContent);
async function openMenu() {
  fireEvent.click(screen.getByRole("button", { name: "Feld" }));
  // Its code is loaded the first time.
  await screen.findByRole(
    "listbox",
    { name: "Feld hinzufügen", hidden: true },
    { timeout: 30_000 },
  );
  await act(async () => {});
}
const choose = (name: RegExp) =>
  fireEvent.click(screen.getByRole("option", { name, hidden: true }));
const input = (name: string) =>
  document.querySelector<HTMLInputElement>(
    `[data-control="${name}"] input:not([type=hidden]), [data-control="${name}"] textarea`,
  )!;

describe("the menu of the own fields", () => {
  it("offers only the empty ones without the right to manage", async () => {
    render(list([note]));
    await openMenu();
    expect(names()).toEqual(["Notiz"]);
  });

  it("lists the values of the app, then fields of the workspace and of the project", async () => {
    const priority: Control = {
      name: "priority",
      label: "Priorität",
      kind: "line",
    };
    const own = { ...note, field: { ...note.field!, own: true } };
    render(
      <ValueList
        task={{ ...task, values: { ...task.values, priority: [] } }}
        controls={[own, made, priority]}
        statuses={[]}
        timeZones={[]}
        adding={[project]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Angabe" })).toBeNull();
    await openMenu();
    expect(names()).toEqual([
      "Priorität",
      "Aufwand",
      "KundeNeu im Projekt",
      "Notiz",
      "Neues Feld",
    ]);
  });

  it("takes a field over and puts the focus into it once it is there", async () => {
    server.add.mockResolvedValue({ status: "added", name: "field.2" });
    const view = render(list([note], [project]));
    await openMenu();
    expect(names()).toEqual(["Notiz", "KundeNeu im Projekt", "Neues Feld"]);
    choose(/Kunde/);
    await waitFor(() =>
      expect(server.add).toHaveBeenCalledWith("p", "t", { fieldId: "9" }),
    );
    view.rerender(list([note, made], [project]));
    await waitFor(() => expect(document.activeElement).toBe(input("field.2")));
  });

  it("creates a field for the chosen project and keeps what was refused", async () => {
    server.add.mockResolvedValue({ status: "refused", message: "Nein." });
    render(list([], [project, { id: "q", name: "Garten", adoptable: [] }]));
    await openMenu();
    choose(/Neues Feld/);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Aufwand" },
    });
    expect(
      screen.getByRole("combobox", { name: "Gilt für Projekt" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
    await waitFor(() => screen.getByText("Nein."));
    expect(server.add).toHaveBeenCalledWith("p", "t", {
      name: "Aufwand",
      type: "text",
      options: [],
    });
    expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe(
      "Aufwand",
    );
  });
});
