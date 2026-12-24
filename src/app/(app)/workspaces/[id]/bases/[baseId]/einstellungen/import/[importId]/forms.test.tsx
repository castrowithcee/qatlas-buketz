// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExecuteForm, MappingForm, type TableRow } from "./forms";

vi.mock("../actions", () => ({
  applyTargetAction: vi.fn(),
  columnsAction: vi.fn(),
  discardAction: vi.fn(),
  executeAction: vi.fn(),
  mappingAction: vi.fn(),
  retryAction: vi.fn(),
}));

afterEach(cleanup);

const job = {
  workspaceId: "w",
  baseId: "b",
  importId: "i",
  version: 1,
  path: "/p",
};

describe("the mapping", () => {
  const table: TableRow = {
    key: "t",
    label: "Kunden",
    choice: "new",
    choices: [{ id: "new", name: "Neu anlegen" }],
    notices: [],
    type: null,
    types: null,
    fields: [
      {
        key: "f",
        label: "Umsatz",
        choice: "new",
        choices: [{ id: "new", name: "Neu anlegen" }],
        notices: ["Formel: Werte kommen als Text."],
        type: "text",
        types: [{ id: "text", name: "Text" }],
        options: [],
      },
    ],
  };

  it("keeps the details of a table folded", () => {
    render(<MappingForm {...job} tables={[table]} persons={[]} />);
    const details = screen.getByText("Kunden", { selector: "summary span" });
    expect(details.closest("details")!.open).toBe(false);
    expect(screen.getByText("Felder: 1, mit Hinweis: 1")).toBeDefined();
    expect(screen.getByLabelText("Typ von Umsatz, falls neu")).toBeDefined();
  });
});

describe("starting the import", () => {
  const form = (canManage: boolean, needsManage: boolean) =>
    render(
      <ExecuteForm
        {...job}
        canManage={canManage}
        needsManage={needsManage}
        different={1}
        isArchived={false}
        announcement="Neu angelegt werden 1 Einträge."
        rows={[
          { key: '["t","1"]', title: "A", different: true, children: "A" },
        ]}
      />,
    );

  it("offers to overwrite only to who manages the base", () => {
    form(false, false);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Import starten" }),
    ).toBeDefined();
  });

  it("says beforehand that new structure needs a manager", () => {
    form(false, true);
    expect(screen.getByRole("alert").textContent).toContain("verwaltet");
    expect(screen.queryByRole("button", { name: "Import starten" })).toBeNull();
    cleanup();
    form(true, true);
    expect(
      screen.getByRole("button", { name: "Import starten" }),
    ).toBeDefined();
  });
});
