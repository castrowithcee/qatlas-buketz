// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ProjectFieldWithOptions } from "@/lib/fields";
import { moveFieldAction } from "./actions";
import { ProjectFieldScreen } from "./field-screen";

vi.mock("../../../../felder/delete-actions", () => ({}));

vi.mock("./actions", () => ({
  addFieldAction: vi.fn(),
  changeBindingAction: vi.fn(),
  changeEntryAction: vi.fn(),
  changeFieldAction: vi.fn(),
  changeOptionAction: vi.fn(),
  convertFieldAction: vi.fn(),
  createFieldAction: vi.fn(),
  createOptionAction: vi.fn(),
  moveFieldAction: vi.fn(),
  saveValueAction: vi.fn(),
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

const field = (name: string, own: boolean): ProjectFieldWithOptions => ({
  id: name,
  fieldId: `f-${name}`,
  name,
  description: "",
  type: "text",
  archived: false,
  target: "task",
  required: false,
  alwaysShown: false,
  defaultValue: null,
  version: 4,
  own,
  definitionVersion: 2,
  options: [],
});

const screenOf = (canManage: boolean) => (
  <ProjectFieldScreen
    workspaceId="w"
    projectId="p"
    projectVersion={1}
    values={{}}
    people={[]}
    canManage={canManage}
    canEdit={canManage}
    canManageShared={false}
    sections={[
      {
        target: "task",
        title: "Felder der Aufgaben",
        intro: "",
        fields: [field("Gemeinsam", false), field("Eigen", true)],
        addable: [],
      },
    ]}
  />
);

const menu = (of: string) =>
  screen.getByRole("menu", { name: `Aktionen für ${of}` });

describe("ProjectFieldScreen", () => {
  it("lets a project manager without workspace rights change only its own fields", () => {
    render(screenOf(true));
    expect(menu("Eigen").textContent).toContain("Umbenennen");
    expect(menu("Eigen").textContent).toContain("Archivieren");
    expect(menu("Gemeinsam").textContent).not.toContain("Umbenennen");
    expect(menu("Gemeinsam").textContent).not.toContain("Archivieren");
    expect(menu("Eigen").textContent).toContain("Löschen");
    expect(menu("Gemeinsam").textContent).not.toContain("Löschen");

    fireEvent.click(screen.getByRole("button", { name: "Gemeinsam" }));
    const sheet = screen.getByRole("dialog", { name: "Gemeinsam" });
    // Required and default value belong to the project, the definition does not.
    expect(within(sheet).getByRole("checkbox", { name: "Pflichtfeld" }));
    expect(within(sheet).queryByRole("textbox", { name: "Name" })).toBeNull();
    expect(sheet.textContent).not.toContain("Typ umwandeln");
  });

  it("moves a field with the version of its place in the project", () => {
    render(screenOf(true));
    fireEvent.click(
      within(menu("Eigen")).getByRole("menuitem", { name: "Nach oben" }),
    );
    const form = vi.mocked(moveFieldAction).mock.lastCall![0];
    expect(Object.fromEntries(form)).toEqual({
      projectId: "p",
      bindingId: "Eigen",
      version: "4",
      after: "",
    });
  });

  it("does not offer moving while searching", () => {
    render(screenOf(true));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "eig" },
    });
    expect(menu("Eigen").textContent).not.toContain("Nach oben");
  });

  it("offers nothing to who only views", () => {
    render(screenOf(false));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: /hinzufügen/ })).toBeNull();
  });
});
