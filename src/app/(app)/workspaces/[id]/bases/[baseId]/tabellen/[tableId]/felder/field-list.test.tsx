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
import { FieldList } from "./field-list";
import { changedEntries, CreateFieldSheet } from "./field-sheets";
import { linkText, lookupText, typeText } from "./field-text";
import type { ShownField } from "./types";

const actions = vi.hoisted(() => ({
  createBaseFieldAction: vi.fn(),
  changeBaseFieldAction: vi.fn(),
  createBaseOptionAction: vi.fn(),
  changeBaseOptionAction: vi.fn(),
}));
vi.mock("../../../../field-actions", () => actions);
vi.mock("@/app/_ui/sidebar-actions", () => ({ useScript: () => true }));

afterEach(cleanup);
// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});

const field = (
  id: string,
  name: string,
  extra: Partial<ShownField> = {},
): ShownField => ({
  id,
  name,
  description: "",
  type: "text",
  format: null,
  required: false,
  defaultValue: null,
  version: 3,
  detail: null,
  options: [],
  ...extra,
});
const fields = [
  field("a", "Name"),
  field("b", "Bestand", { type: "number", description: "Im Lager" }),
];
const list = (canManage: boolean) => (
  <FieldList
    workspaceId="w"
    baseId="b"
    tableId="t"
    fields={fields}
    people={[]}
    canManage={canManage}
  />
);
const shown = () =>
  within(screen.getByRole("list", { name: "Felder" }))
    .queryAllByRole("listitem")
    .map((item) => item.textContent);

describe("the fields of a table", () => {
  it("narrows by name, description and type and counts them", () => {
    render(list(false));
    expect(screen.getByRole("status").textContent).toBe("2 Felder");
    fireEvent.change(screen.getByRole("searchbox", { name: "Feld suchen" }), {
      target: { value: "lager" },
    });
    expect(shown()).toEqual(["BestandZahlIm Lager"]);
    expect(screen.getByRole("status").textContent).toBe("1 Feld");
    fireEvent.change(screen.getByRole("combobox", { name: "Typ" }), {
      target: { value: "text" },
    });
    expect(shown()).toEqual([]);
  });

  it("offers a reader no action", () => {
    render(list(false));
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("menu", { hidden: true })).toBeNull();
  });

  it("sends a move with the version of the field", async () => {
    actions.changeBaseFieldAction.mockResolvedValue(null);
    render(list(true));
    const menu = within(
      screen.getByRole("menu", {
        name: "Aktionen für Feld Name",
        hidden: true,
      }),
    );
    fireEvent.click(
      menu.getByRole("menuitem", { name: "Nach unten", hidden: true }),
    );
    await waitFor(() =>
      expect(actions.changeBaseFieldAction).toHaveBeenCalled(),
    );
    const sent = actions.changeBaseFieldAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(sent)).toMatchObject({
      fieldId: "a",
      version: "3",
      command: "down",
    });
  });

  it("shows a formula, which the form for a new field does not offer", () => {
    render(
      <FieldList
        workspaceId="w"
        baseId="b"
        tableId="t"
        fields={[...fields, field("c", "Wert", { type: "formula" })]}
        people={[]}
        canManage={false}
      />,
    );
    expect(shown().at(-1)).toBe("WertFormel");
    cleanup();
    render(
      <CreateFieldSheet
        place={{ workspaceId: "w", baseId: "b", tableId: "t" }}
        people={[]}
        onClose={() => {}}
        onCreated={() => {}}
      />,
    );
    const types = within(screen.getByRole("combobox", { name: "Typ" }))
      .getAllByRole("option")
      .map(({ textContent }) => textContent);
    expect(types).toContain("Zahl");
    for (const type of ["Formel", "Verknüpfung", "Wert aus Verknüpfung"]) {
      expect(types).not.toContain(type);
    }
  });

  it("saves from the sheet what was entered there", async () => {
    actions.changeBaseFieldAction.mockClear();
    actions.changeBaseFieldAction.mockResolvedValue(null);
    render(list(true));
    fireEvent.click(
      within(
        screen.getByRole("menu", {
          name: "Aktionen für Feld Name",
          hidden: true,
        }),
      ).getByRole("menuitem", { name: "Bearbeiten", hidden: true }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Beschreibung" }), {
      target: { value: "Neu" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Speichern" }));
    await waitFor(() =>
      expect(actions.changeBaseFieldAction).toHaveBeenCalled(),
    );
    const sent = actions.changeBaseFieldAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(sent)).toEqual({
      workspaceId: "w",
      baseId: "b",
      tableId: "t",
      fieldId: "a",
      version: "3",
      command: "save",
      description: "Neu",
    });
  });

  it("sends of an edit only what was changed", () => {
    const form = (entries: [string, string][]) => {
      const data = new FormData();
      for (const [name, value] of entries) data.append(name, value);
      return data;
    };
    const start = form([
      ["name", "A"],
      ["description", ""],
      ["default", "1"],
    ]);
    const now = form([
      ["name", "A"],
      ["description", "neu"],
      ["required", "true"],
    ]);
    expect([...changedEntries(start, now)]).toEqual([
      ["description", "neu"],
      ["required", "true"],
      ["setDefault", "true"],
    ]);
  });

  it("calls a number by its format", () => {
    const number = { type: "number" } as const;
    expect(
      [
        { kind: "plain" } as const,
        { kind: "percent" } as const,
        { kind: "currency", currency: "EUR" } as const,
      ].map((format) => typeText({ ...number, format })),
    ).toEqual(["Zahl", "Prozent", "Betrag"]);
    expect(typeText({ type: "url", format: null })).toBe("Link");
    expect(typeText({ type: "formula", format: { kind: "percent" } })).toBe(
      "Formel",
    );
  });

  it("says in words where a field leads, without naming what is hidden", () => {
    const one = { kind: "entry", multiple: false } as const;
    expect(linkText(one, "Winzer")).toBe("Verknüpfung zu Winzer, ein Ziel");
    expect(linkText(one, null, "Geheim")).toBe(
      "Verknüpfung, ein Ziel, Ziel: Keine Berechtigung",
    );
    expect(lookupText("sum", "Preis", "Winzer")).toBe(
      "Wert aus Verknüpfung: Summe von Preis über Winzer",
    );
    expect(lookupText(null, null, "Winzer")).toBe(
      "Wert aus Verknüpfung über Winzer: Keine Berechtigung",
    );
  });
});
