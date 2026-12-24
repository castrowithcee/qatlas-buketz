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
import { BaseHeader } from "./[baseId]/base-header";
import { TableList } from "./[baseId]/table-forms";
import { TableSwitcher } from "./[baseId]/table-switcher";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/workspaces/w/bases/b",
  useSelectedLayoutSegments: () => [],
}));
const actions = vi.hoisted(() => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
  createTableAction: vi.fn(),
  changeTableAction: vi.fn(),
}));
vi.mock("./actions", () => actions);
vi.mock("../projekte/actions", () => ({
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
}));
vi.mock("../wissen/actions", () => ({
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
}));

afterEach(cleanup);
// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});

const items = (menu: string) =>
  within(screen.getByRole("menu", { name: menu, hidden: true }))
    .queryAllByRole("menuitem", { hidden: true })
    .map((item) => item.textContent);

describe("the pages of a base", () => {
  const base = { id: "b", name: "Inventar", version: 1, archived: false };

  it("offers its menu without an export, and a reader no changes", () => {
    render(<BaseHeader workspaceId="w" base={base} canManage />);
    expect(items("Aktionen für Base Inventar")).toEqual([
      "Umbenennen",
      "Personen einladen",
      "Einstellungen",
      "Link kopieren",
      "Archivieren",
    ]);
    cleanup();
    render(<BaseHeader workspaceId="w" base={base} canManage={false} />);
    expect(items("Aktionen für Base Inventar")).toEqual([
      "Personen",
      "Link kopieren",
    ]);
  });

  it("leads a manager alone from the switcher to the management", () => {
    const tables = [{ id: "a", name: "Geräte" }];
    const switcher = (canManage: boolean) => (
      <TableSwitcher
        workspaceId="w"
        baseId="b"
        tables={tables}
        current="a"
        canManage={canManage}
      />
    );
    render(switcher(true));
    expect(items("Tabelle wechseln")).toEqual(["Tabellen anlegen und ordnen"]);
    cleanup();
    render(switcher(false));
    expect(items("Tabelle wechseln")).toEqual([]);
  });

  it("sends a move from the menu with the version of the table", async () => {
    actions.changeTableAction.mockResolvedValue(null);
    render(
      <TableList
        workspaceId="w"
        baseId="b"
        tables={[
          { id: "a", name: "Geräte", version: 2 },
          { id: "c", name: "Räume", version: 1 },
        ]}
      />,
    );
    const menu = within(
      screen.getByRole("menu", {
        name: "Aktionen für Tabelle Geräte",
        hidden: true,
      }),
    );
    fireEvent.click(
      menu.getByRole("menuitem", { name: "Nach unten", hidden: true }),
    );
    await waitFor(() => expect(actions.changeTableAction).toHaveBeenCalled());
    const sent = actions.changeTableAction.mock.calls[0]![1] as FormData;
    expect(Object.fromEntries(sent)).toMatchObject({
      tableId: "a",
      version: "2",
      command: "down",
    });
  });
});
