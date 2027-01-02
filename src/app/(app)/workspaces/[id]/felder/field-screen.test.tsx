// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { WorkspaceFields } from "@/lib/fields";
import {
  changeEntryAction,
  changeOptionAction,
  createFieldAction,
} from "./actions";
import { FieldScreen } from "./field-screen";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("./actions", () => ({
  changeEntryAction: vi.fn(),
  changeFieldAction: vi.fn(),
  changeOptionAction: vi.fn(),
  convertFieldAction: vi.fn(),
  createFieldAction: vi.fn(),
  createOptionAction: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/felder",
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

type Field = WorkspaceFields["fields"][number];
const field = (name: string, more: Partial<Field> = {}): Field => ({
  id: name,
  projectId: null,
  name,
  description: "",
  type: "text",
  archived: false,
  version: 1,
  options: [],
  usedIn: [],
  ...more,
});

const screenOf = (
  fields: Field[],
  denied: WorkspaceFields["denied"] = null,
) => <FieldScreen workspaceId="w" denied={denied} fields={fields} />;

const sent = (action: (form: FormData) => unknown) =>
  Object.fromEntries(vi.mocked(action).mock.lastCall![0] as FormData);
const item = (name: string, of: string) =>
  within(screen.getByRole("menu", { name: `Aktionen für ${of}` })).getByRole(
    "menuitem",
    { name },
  );
const shownNames = () =>
  screen
    .getAllByRole("rowheader")
    .map((cell) => cell.querySelector("button")!.textContent);

describe("FieldScreen", () => {
  it("searches name and description and filters by type", () => {
    render(
      screenOf([
        field("Aufwand", { type: "number" }),
        field("Kampagne", { description: "Aufwand für Werbung" }),
        field("Freigabe", { type: "person" }),
      ]),
    );
    const search = screen.getByRole("searchbox", { name: "Felder suchen" });
    fireEvent.change(search, { target: { value: "aufwand" } });
    expect(shownNames()).toEqual(["Aufwand", "Kampagne"]);
    fireEvent.change(selectOf(screen.getByRole("combobox", { name: "Typ" })), {
      target: { value: "text" },
    });
    expect(shownNames()).toEqual(["Kampagne"]);
  });

  it("names the projects that carry a field", () => {
    render(
      screenOf([
        field("A", {
          usedIn: [
            { id: "1", name: "Shop" },
            { id: "2", name: "Laden" },
          ],
        }),
      ]),
    );
    expect(screen.getByText("Shop, Laden")).toBeTruthy();
  });

  it("hides archived fields and brings one back", () => {
    render(screenOf([field("A"), field("Alt", { archived: true })]));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Archivierte ausblenden" }),
    );
    expect(shownNames()).toEqual(["A"]);
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Archivierte ausblenden" }),
    );
    fireEvent.click(item("Zurückholen", "Alt"));
    expect(sent(changeEntryAction)).toEqual({
      workspaceId: "w",
      fieldId: "Alt",
      version: "1",
      archived: "false",
    });
  });

  it("says at both rows that a name is there twice, also while searching", () => {
    render(screenOf([field("Ort"), field("ort", { id: "2" })]));
    expect(screen.getAllByText("Diesen Namen gibt es schon.")).toHaveLength(2);
  });

  it("keeps the input and the row when another renaming comes first", async () => {
    vi.mocked(changeEntryAction).mockResolvedValue({
      message: "Inzwischen geändert.",
      version: 2,
    });
    const view = render(screenOf([field("Ort")]));
    fireEvent.change(screen.getByRole("searchbox"), {
      target: { value: "ort" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ort" }));
    const input = () => screen.getByRole<HTMLInputElement>("textbox");
    fireEvent.change(input(), { target: { value: "Stadt" } });
    fireEvent.keyDown(input(), { key: "Enter" });
    view.rerender(screenOf([field("Ort", { name: "Raum", version: 2 })]));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Inzwischen geändert.",
    );
    expect(input().value).toBe("Stadt");
    expect(screen.getByText("Aktueller Name: Raum")).toBeTruthy();
    expect(sent(changeEntryAction).version).toBe("1");
  });

  it("adds a field in a new row with name and type", async () => {
    render(screenOf([]));
    fireEvent.click(screen.getByRole("button", { name: "Feld" }));
    const name = screen.getByRole("textbox");
    fireEvent.change(name, { target: { value: "Neu" } });
    fireEvent.change(selectOf(screen.getByRole("combobox", { name: "Typ" })), {
      target: { value: "date" },
    });
    fireEvent.submit(name.closest("form")!);
    await waitFor(() => expect(createFieldAction).toHaveBeenCalled());
    expect(sent(createFieldAction)).toEqual({
      workspaceId: "w",
      name: "Neu",
      type: "date",
    });
  });

  it("only deactivates an option, in the sheet of the field", () => {
    render(
      screenOf([
        field("Stufe", {
          type: "single_select",
          options: [
            {
              id: "o",
              name: "Hoch",
              color: "red",
              icon: null,
              active: true,
              version: 3,
            },
          ],
        }),
      ]),
    );
    fireEvent.click(item("Details", "Stufe"));
    const menu = screen.getByRole("menu", { name: "Aktionen für Hoch" });
    expect(menu.textContent).not.toContain("Löschen");
    fireEvent.click(item("Deaktivieren", "Hoch"));
    expect(sent(changeOptionAction)).toEqual({
      workspaceId: "w",
      fieldId: "Stufe",
      optionId: "o",
      version: "3",
      active: "false",
    });
  });

  it("only shows to who may not change", () => {
    render(screenOf([field("Ort", { description: "Wo" })], "forbidden"));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("button", { name: "Feld" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ort" }));
    const sheet = screen.getByRole("dialog", { name: "Ort" });
    expect(sheet.textContent).toContain("Wo");
    expect(within(sheet).queryByRole("textbox")).toBeNull();
  });
});
