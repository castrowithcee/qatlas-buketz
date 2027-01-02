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
import type { CatalogEntry } from "@/lib/catalogs";
import type { EntryList } from "@/lib/catalogs/lists";
import {
  changeCatalogEntryAction,
  createCatalogEntryAction,
  deleteSynonymAction,
} from "./actions";
import { deleteListAction } from "./list-actions";
import { CatalogScreen } from "./catalog-screen";
import { ToArea } from "./to-area";

vi.mock("./actions", () => ({
  createCatalogEntryAction: vi.fn(),
  changeCatalogEntryAction: vi.fn(),
  deleteCatalogEntryAction: vi.fn(),
  createSynonymAction: vi.fn(),
  changeSynonymAction: vi.fn(),
  deleteSynonymAction: vi.fn(),
}));

vi.mock("./list-actions", () => ({
  createListAction: vi.fn(),
  renameListAction: vi.fn(),
  deleteListAction: vi.fn(),
}));
vi.mock("../projekte/[projectId]/einstellungen/list-actions", () => ({
  makeDefaultListAction: vi.fn(),
}));

const replace = vi.fn();
vi.mock("next/navigation", () => ({
  usePathname: () => "/workspaces/w/kataloge/etiketten",
  useRouter: () => ({ replace }),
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

const label = (
  name: string,
  more: Partial<CatalogEntry> = {},
): CatalogEntry => ({
  id: name,
  name,
  active: true,
  version: 1,
  color: "blue",
  ...more,
});

const screenOf = (
  entries: CatalogEntry[],
  denied: "forbidden" | null = null,
) => (
  <CatalogScreen
    area="etiketten"
    workspaceId="w"
    denied={denied}
    catalogs={{ labels: entries }}
    synonyms={[]}
  />
);

const sent = (action: (form: FormData) => unknown) =>
  Object.fromEntries(vi.mocked(action).mock.lastCall![0] as FormData);
const row = (name: string) =>
  screen.getByRole("rowheader", { name: new RegExp(name) }).closest("tr")!;
const item = (name: string, entry: string) =>
  within(screen.getByRole("menu", { name: `Aktionen für ${entry}` })).getByRole(
    "menuitem",
    { name },
  );
const field = () => screen.getByRole<HTMLInputElement>("textbox");

function rename(from: string, to: string) {
  fireEvent.click(screen.getByRole("button", { name: from }));
  fireEvent.change(field(), { target: { value: to } });
  fireEvent.keyDown(field(), { key: "Enter" });
}

describe("CatalogScreen", () => {
  it("renames in place with the version that was shown", async () => {
    render(screenOf([label("Shop")]));
    rename("Shop", "Laden");
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(sent(changeCatalogEntryAction)).toEqual({
      workspaceId: "w",
      catalog: "labels",
      entryId: "Shop",
      version: "1",
      name: "Laden",
    });
  });

  it("says at both rows that a name is there twice", () => {
    render(screenOf([label("Shop"), label("shop", { id: "2" })]));
    expect(screen.getAllByText("Diesen Namen gibt es schon.")).toHaveLength(2);
  });

  it("keeps the input on a conflict and overwrites only on a second Enter", async () => {
    vi.mocked(changeCatalogEntryAction).mockResolvedValueOnce({
      message: "Inzwischen geändert.",
      version: 2,
    });
    const view = render(screenOf([label("Shop")]));
    rename("Shop", "Laden");
    view.rerender(screenOf([label("Shop", { name: "Handel", version: 2 })]));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Inzwischen geändert.",
    );
    expect(field().value).toBe("Laden");
    expect(screen.getByText("Aktueller Name: Handel")).toBeTruthy();

    vi.mocked(changeCatalogEntryAction).mockResolvedValueOnce({
      message: "Inzwischen geändert.",
      version: 2,
    });
    fireEvent.blur(field());
    await waitFor(() =>
      expect(changeCatalogEntryAction).toHaveBeenCalledTimes(2),
    );
    expect(sent(changeCatalogEntryAction).version).toBe("1");

    await screen.findByRole("alert");
    fireEvent.keyDown(field(), { key: "Enter" });
    await waitFor(() =>
      expect(changeCatalogEntryAction).toHaveBeenCalledTimes(3),
    );
    expect(sent(changeCatalogEntryAction).version).toBe("2");
  });

  it("adds in a new row that stays for the next one", async () => {
    render(screenOf([label("Shop")]));
    fireEvent.click(screen.getByRole("button", { name: "Etikett" }));
    expect(document.activeElement).toBe(field());
    fireEvent.change(field(), { target: { value: "shop" } });
    fireEvent.submit(field().form!);
    expect(
      await screen.findByText("„shop“ angelegt. Diesen Namen gibt es schon."),
    ).toBeTruthy();
    expect(sent(createCatalogEntryAction)).toEqual({
      workspaceId: "w",
      catalog: "labels",
      name: "shop",
      color: "gray",
    });
    expect(field().value).toBe("");
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("moves through the menu and reports a refusal at the row", async () => {
    vi.mocked(changeCatalogEntryAction).mockResolvedValue({
      message: "Geht nicht.",
    });
    render(screenOf([label("A"), label("B"), label("C")]));
    fireEvent.click(item("Nach oben", "C"));
    expect(sent(changeCatalogEntryAction).after).toBe("A");
    fireEvent.click(item("Nach oben", "B"));
    expect(sent(changeCatalogEntryAction).after).toBe("");
    fireEvent.click(item("Nach unten", "A"));
    expect(sent(changeCatalogEntryAction).after).toBe("B");
    await waitFor(() =>
      expect(within(row("C")).getByRole("alert").textContent).toBe(
        "Geht nicht.",
      ),
    );
  });

  it("hides deactivated entries and brings one back", () => {
    render(screenOf([label("Shop"), label("Alt", { active: false })]));
    const hide = screen.getByRole("checkbox", {
      name: "Deaktivierte ausblenden",
    });
    fireEvent.click(hide);
    expect(screen.queryByRole("button", { name: "Alt" })).toBeNull();
    fireEvent.click(hide);
    fireEvent.click(item("Reaktivieren", "Alt"));
    expect(sent(changeCatalogEntryAction).active).toBe("true");
  });

  it("only shows to who may not change", () => {
    render(screenOf([label("Shop")], "forbidden"));
    expect(row("Shop")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each([null, "forbidden"] as const)(
    "leads to the fields and the other catalogs, denied: %s",
    (denied) => {
      render(screenOf([label("Shop")], denied));
      const tabs = within(
        screen.getByRole("navigation", { name: "Felder und Kataloge" }),
      ).getAllByRole("link");
      expect(
        tabs.map((tab) => [tab.textContent, tab.getAttribute("href")]),
      ).toEqual([
        ["Felder", "/workspaces/w/felder"],
        ["Status und Typen", "/workspaces/w/kataloge/status"],
        ["Etiketten", "/workspaces/w/kataloge/etiketten"],
        ["Synonyme", "/workspaces/w/kataloge/synonyme"],
      ]);
      expect(tabs[2]!.getAttribute("aria-current")).toBe("page");
    },
  );

  it("asks before deleting synonyms and reports at the row", async () => {
    vi.mocked(deleteSynonymAction).mockResolvedValue({
      message: "Inzwischen geändert.",
      version: 2,
    });
    render(
      <CatalogScreen
        area="synonyme"
        workspaceId="w"
        denied={null}
        catalogs={{}}
        synonyms={[{ id: "s", terms: ["a", "b"], version: 1 }]}
      />,
    );
    fireEvent.click(item("Löschen", "a, b"));
    expect(deleteSynonymAction).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Endgültig löschen" }));
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Inzwischen geändert.",
    );
  });
});

describe("ToArea", () => {
  it.each([
    ["", "status"],
    ["#task-types", "status#task-types"],
    ["#labels", "etiketten"],
    ["#synonyme", "synonyme"],
  ])("replaces the address with the anchor %s", (hash, target) => {
    window.location.hash = hash;
    render(<ToArea workspaceId="w" />);
    expect(replace).toHaveBeenLastCalledWith(
      `/workspaces/w/kataloge/${target}`,
    );
  });
});

describe("lists of statuses", () => {
  const list = (name: string, more: Partial<EntryList> = {}): EntryList => ({
    ...{ id: name, name, projectId: null, isDefault: false },
    ...{ projects: [], version: 1 },
    ...more,
  });
  const standard = list("Standard", { isDefault: true, projects: ["p"] });
  const showLists = (lists: EntryList[], denied: "forbidden" | null = null) =>
    render(
      <CatalogScreen
        area="status"
        workspaceId="w"
        denied={denied}
        catalogs={{
          statuses: [label("Offen", { listId: "Standard", category: "open" })],
        }}
        synonyms={[]}
        lists={{ statuses: lists }}
        projects={[
          { id: "p", name: "Umbau", archived: false, canManage: true },
        ]}
      />,
    );
  const menu = (name: string) =>
    screen.queryByRole("button", { name: `Aktionen für Statusliste ${name}` });

  it("offers a new list and no menu of lists while there is only one", () => {
    showLists([standard]);
    expect(
      screen.getByRole("button", { name: "Neue Statusliste" }),
    ).toBeTruthy();
    expect(menu("Standard")).toBeNull();
    expect(row("Offen")).toBeTruthy();
  });

  it("says what follows before it deletes the default list", async () => {
    vi.mocked(deleteListAction).mockResolvedValue(null);
    showLists([standard, list("Sales")]);
    fireEvent.click(menu("Standard")!);
    fireEvent.click(item("Löschen", "Statusliste Standard"));
    const dialog = screen.getByRole("dialog", {
      name: "Liste „Standard“ löschen",
    });
    expect(dialog.textContent).toContain("keine Aufgabe verliert ihren Status");
    expect(dialog.textContent).toContain("Danach ist „Sales“ der Standard");
    fireEvent.click(within(dialog).getByRole("button", { name: "Löschen" }));
    await waitFor(() =>
      expect(deleteListAction).toHaveBeenCalledWith(
        ...["w", "statuses", "Standard", 1],
      ),
    );
  });

  it("offers an unused own list for deletion and no menu without the right", () => {
    const left = list("Alt", { projectId: "p" });
    showLists([standard, list("Sales"), left]);
    expect(
      screen.getByRole("button", {
        name: "Aktionen für eigene Statusliste Alt von Umbau",
      }),
    ).toBeTruthy();
    cleanup();
    showLists([standard, list("Sales")], "forbidden");
    expect(menu("Sales")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Neue Statusliste" }),
    ).toBeNull();
  });
});
