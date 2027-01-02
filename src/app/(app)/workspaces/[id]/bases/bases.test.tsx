// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { NavWorkspace } from "@/app/_ui/nav-entries";
import { OwnPlacesProvider } from "@/app/_ui/own-places";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BaseHeader } from "./[baseId]/base-header";
import { useOfferMainAction } from "./[baseId]/main-action";
import { TableBar, TableLink } from "./[baseId]/table-bar";
import { TableSwitcher } from "./[baseId]/table-switcher";
import { renderWithTexts as render } from "../../../../../../tests/intl";

const tipped = (text: string, root: ParentNode = document) =>
  root.querySelector<HTMLElement>(`[data-tip="${text}"]`);

const router = vi.hoisted(() => ({ push: vi.fn() }));
const shown = vi.hoisted(() => ({ segments: [] as string[] }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/workspaces/w/bases/b",
  useSelectedLayoutSegments: () => shown.segments,
}));
const actions = vi.hoisted(() => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
  createTableAction: vi.fn(),
  addBaseTableAction: vi.fn(),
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

afterEach(() => {
  cleanup();
  shown.segments = [];
});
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

  it("offers to save it as a template only to who manages it and sees templates", () => {
    const shown = (canManage: boolean, seesTemplates: boolean) => {
      render(
        <OwnPlacesProvider
          workspaces={[
            {
              id: "w",
              seesTemplates,
              personalPlaces: ["b"],
            } as NavWorkspace,
          ]}
        >
          <BaseHeader workspaceId="w" base={base} canManage={canManage} />
        </OwnPlacesProvider>,
      );
      const offered = items("Aktionen für Base Inventar").includes(
        "Als Vorlage speichern",
      );
      cleanup();
      return offered;
    };
    // Also in a personal area.
    expect(shown(true, true)).toBe(true);
    expect(shown(false, true)).toBe(false);
    expect(shown(true, false)).toBe(false);
  });

  it("offers its menu, and a reader the export but no changes", () => {
    render(<BaseHeader workspaceId="w" base={base} canManage />);
    expect(items("Aktionen für Base Inventar")).toEqual([
      "Umbenennen",
      "Symbol ändern",
      "Personen einladen",
      "Einstellungen",
      "Exportieren",
      "In Seite einbetten",
      "Link kopieren",
      "Archivieren",
      "Löschen",
    ]);
    cleanup();
    render(<BaseHeader workspaceId="w" base={base} canManage={false} />);
    expect(items("Aktionen für Base Inventar")).toEqual([
      "Personen",
      "Exportieren",
      "In Seite einbetten",
      "Link kopieren",
    ]);
  });

  it("leads back into the personal area from a base in one, which its owner can hand over", () => {
    render(
      <OwnPlacesProvider
        workspaces={[{ ownPlaces: ["b"] } as unknown as NavWorkspace]}
      >
        <BaseHeader
          workspaceId="w"
          base={base}
          canManage={false}
          personal={{ href: "/area", own: true, ownerName: "Mia", rules: null }}
        />
      </OwnPlacesProvider>,
    );
    for (const name of ["Persönlich", "Zurück zum persönlichen Bereich"]) {
      expect(screen.getByRole("link", { name }).getAttribute("href")).toBe(
        "/area",
      );
    }
    expect(items("Aktionen für Base Inventar")).toEqual([
      "Personen",
      "Exportieren",
      "In Seite einbetten",
      "Ans Team übergeben",
      "Link kopieren",
    ]);
  });

  it("shows in its head what the page below creates, as long as it does", () => {
    const run = vi.fn();
    function Below({ label }: { label: string | null }) {
      useOfferMainAction(label, run);
      return null;
    }
    const page = (label: string | null) => (
      <>
        <BaseHeader workspaceId="w" base={base} canManage={false} />
        <Below label={label} />
      </>
    );
    const { rerender } = render(page("Eintrag"));
    fireEvent.click(screen.getByRole("button", { name: "Eintrag" }));
    expect(run).toHaveBeenCalledOnce();
    rerender(page("Feld"));
    expect(tipped("Feld anlegen")).toBeTruthy();
    expect(tipped("Eintrag anlegen")).toBeNull();
    rerender(page(null));
    expect(tipped("Feld anlegen")).toBeNull();
  });

  it.each([
    ["Eintrag", ["tabellen", "a"], "entries"],
    ["Feld", ["tabellen", "a", "felder"], "structure"],
    ["Verknüpfung", ["beziehungen"], "links"],
    ["Regel", ["regeln"], "structure"],
  ] as const)(
    "keeps the room of %s until the page offers it, so that nothing moves",
    (label, segments, right) => {
      shown.segments = [...segments];
      const none = { entries: false, structure: false, links: false };
      const head = (creates: typeof none) => (
        <BaseHeader
          workspaceId="w"
          base={base}
          canManage={false}
          creates={creates}
        />
      );
      const { rerender } = render(head({ ...none, [right]: true }));
      const room = screen.getByText(label).closest("button")!;
      expect(room.classList.contains("invisible")).toBe(true);
      rerender(head(none));
      expect(screen.queryByText(label)).toBeNull();
    },
  );

  it("keeps no room on a page that creates nothing", () => {
    shown.segments = ["tabellen", "a", "eintraege", "e", "verlauf"];
    const all = { entries: true, structure: true, links: true };
    render(
      <BaseHeader
        workspaceId="w"
        base={base}
        canManage={false}
        creates={all}
      />,
    );
    expect(document.querySelector(".invisible")).toBeNull();
  });

  it("offers who manages alone to create a table", () => {
    const switcher = (onCreate?: () => void) => (
      <TableSwitcher
        workspaceId="w"
        baseId="b"
        tables={[{ id: "a", name: "Geräte" }]}
        current="a"
        onCreate={onCreate}
      />
    );
    render(switcher(vi.fn()));
    expect(items("Tabelle wechseln")).toEqual(["Tabelle anlegen"]);
    cleanup();
    render(switcher());
    expect(items("Tabelle wechseln")).toEqual([]);
  });

  const tables = [
    { id: "a", name: "Geräte", description: "", version: 2 },
    { id: "c", name: "Räume", description: "Alt", version: 1 },
  ];
  const bar = (canManage: boolean) => (
    <TableBar
      workspaceId="w"
      baseId="b"
      tables={tables}
      current="a"
      view="entries"
      canManage={canManage}
    />
  );
  const choose = (name: string) =>
    fireEvent.click(
      within(
        screen.getByRole("menu", {
          name: "Aktionen für Tabelle Geräte",
          hidden: true,
        }),
      ).getByRole("menuitem", { name, hidden: true }),
    );
  const sent = () =>
    Object.fromEntries(
      actions.changeTableAction.mock.calls.at(-1)![1] as FormData,
    );

  it("acts on the chosen table with its version", async () => {
    actions.changeTableAction.mockResolvedValue(null);
    render(bar(true));
    choose("Nach unten");
    await waitFor(() => expect(actions.changeTableAction).toHaveBeenCalled());
    expect(sent()).toMatchObject({
      tableId: "a",
      version: "2",
      command: "down",
    });

    choose("Umbenennen");
    const input = screen.getByRole("textbox", { name: "Name der Tabelle" });
    fireEvent.change(input, { target: { value: "Lampen" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(sent()).toMatchObject({ command: "rename", name: "Lampen" }),
    );
  });

  it("offers a reader no menu, only the way to the fields", () => {
    render(bar(false));
    expect(
      screen.queryByRole("menu", {
        name: "Aktionen für Tabelle Geräte",
        hidden: true,
      }),
    ).toBeNull();
    // On a wide screen beside the views, see EntryViews.
    render(<TableLink workspaceId="w" baseId="b" tableId="a" to="fields" />);
    expect(screen.getByRole("link", { name: "Felder" })).toHaveProperty(
      "href",
      expect.stringContaining("/bases/b/tabellen/a/felder"),
    );
  });

  it("puts on a phone into the switcher what has no room beside it", async () => {
    vi.stubGlobal("matchMedia", () => ({
      matches: true,
      addEventListener() {},
      removeEventListener() {},
    }));
    render(bar(false));
    expect(items("Tabelle wechseln")).toEqual(["Felder"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Felder" }));
    expect(router.push).toHaveBeenLastCalledWith(
      "/workspaces/w/bases/b/tabellen/a/felder",
    );
    cleanup();
    render(bar(true));
    expect(items("Tabelle wechseln")).toEqual([
      "Tabelle anlegen",
      "Felder",
      "Umbenennen",
      "Beschreibung bearbeiten",
      "Duplizieren",
      "Nach oben",
      "Nach unten",
      "Löschen",
    ]);
    actions.changeTableAction.mockResolvedValue(null);
    fireEvent.click(
      within(screen.getByRole("menu", { name: "Tabelle wechseln" })).getByRole(
        "menuitem",
        { name: "Duplizieren" },
      ),
    );
    await waitFor(() => expect(sent()).toMatchObject({ command: "duplicate" }));
    vi.unstubAllGlobals();
  });
});
