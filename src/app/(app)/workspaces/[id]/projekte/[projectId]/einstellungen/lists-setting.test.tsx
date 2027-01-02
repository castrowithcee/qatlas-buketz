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
import { selectOf } from "@/app/_ui/select-test";
import type { ListChoice, SwitchPreview } from "@/lib/catalogs/lists";
import type { ManagedList } from "../../../kataloge/list-sheet";
import {
  addOwnListAction,
  makeDefaultListAction,
  previewListAction,
  switchListAction,
} from "./list-actions";
import { ListSetting } from "./lists-setting";

vi.mock("./list-actions", () => ({
  addOwnListAction: vi.fn(),
  makeDefaultListAction: vi.fn(),
  previewListAction: vi.fn(),
  switchListAction: vi.fn(),
}));
vi.mock("../../../kataloge/list-actions", () => ({
  deleteListAction: vi.fn(),
}));
vi.mock("../../../kataloge/actions", () => ({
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

const shared: ListChoice = {
  ...{ id: "shared", name: "Standard", version: 4 },
  ...{ isOwn: false, isDefault: true },
};
const sales: ListChoice = {
  ...{ id: "sales", name: "Sales", version: 1 },
  ...{ isOwn: false, isDefault: false },
};
const own: ListChoice = {
  ...{ id: "own", name: "Standard", version: 7 },
  ...{ isOwn: true, isDefault: false },
};

const show = ({
  choices = [shared, sales],
  used = shared,
  catalog = "statuses" as ManagedList["catalog"],
  canManageWorkspace = true,
} = {}) =>
  render(
    <ListSetting
      workspaceId="w"
      project={{ id: "p", name: "Umbau" }}
      choices={choices}
      canManageWorkspace={canManageWorkspace}
      list={{
        ...{ catalog, id: used.id, isOwn: used.isOwn, all: !used.isOwn },
        ...{ project: { id: "p", name: "Umbau" }, entries: [] },
      }}
    />,
  );
const control = (name: string) => screen.getByRole("combobox", { name });
const choose = (name: string, value: string) =>
  act(async () =>
    fireEvent.change(selectOf(control(name)), { target: { value } }),
  );
async function items(label: string) {
  fireEvent.click(
    screen.getByRole("button", { name: `Aktionen für ${label}` }),
  );
  return (await screen.findAllByRole("menuitem")).map((it) => it.textContent);
}
const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const send = () =>
  act(async () =>
    fireEvent.submit(screen.getByRole("dialog").querySelector("form")!),
  );

const preview = (more: Partial<SwitchPreview> = {}): SwitchPreview => ({
  version: 12,
  used: [
    { id: "a", name: "Offen", category: "open", tasks: 3, becomes: "lead" },
    { id: "b", name: "Weg", category: "discarded", tasks: 1, becomes: "won" },
  ],
  list: {
    ...{ id: "sales", name: "Sales" },
    entries: [
      { id: "lead", name: "Lead", category: "open", isDefaultDone: false },
      { id: "offer", name: "Angebot", category: "open", isDefaultDone: false },
      { id: "won", name: "Gewonnen", category: "done", isDefaultDone: true },
      { id: "old", name: "Alt", category: "done", isDefaultDone: false },
    ],
  },
  ...more,
});

describe("another list", () => {
  it("is taken with what the person made of each status", async () => {
    vi.mocked(previewListAction).mockResolvedValue({ preview: preview() });
    vi.mocked(switchListAction).mockResolvedValue(null);
    show();
    await choose("Statusliste", "sales");
    const dialog = within(screen.getByRole("dialog"));
    expect(previewListAction).toHaveBeenCalledWith("p", "statuses", "sales");
    expect(dialog.getByText("3 Aufgaben")).toBeDefined();
    expect(dialog.getByText("1 Aufgabe")).toBeDefined();
    const targets = (name: string) =>
      [...selectOf(control(name)).options].map(({ value }) => value);
    // Only of the same category, and a discarded one is done where there is no discarded one.
    expect(targets("„Offen“ wird zu")).toEqual(["lead", "offer"]);
    expect(targets("„Weg“ wird zu")).toEqual(["won"]);
    expect(selectOf(control("„Offen“ wird zu")).value).toBe("lead");
    await choose("„Offen“ wird zu", "offer");
    expect(switchListAction).not.toHaveBeenCalled();
    await send();
    expect(switchListAction).toHaveBeenCalledWith({
      ...{ projectId: "p", catalog: "statuses", listId: "sales", version: 12 },
      mapping: { a: "offer", b: "won" },
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("stays as it was when it is called off", async () => {
    vi.mocked(previewListAction).mockResolvedValue({ preview: preview() });
    show();
    await choose("Statusliste", "sales");
    await press("Abbrechen");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(switchListAction).not.toHaveBeenCalled();
    expect(selectOf(control("Statusliste")).value).toBe("shared");
  });

  it("keeps what was chosen when things have changed meanwhile", async () => {
    vi.mocked(previewListAction).mockResolvedValue({ preview: preview() });
    vi.mocked(switchListAction).mockResolvedValueOnce({
      message: "Geändert.",
      preview: preview({ version: 13 }),
    });
    show();
    await choose("Statusliste", "sales");
    await choose("„Offen“ wird zu", "offer");
    await send();
    expect(screen.getByRole("alert").textContent).toContain("Geändert.");
    expect(selectOf(control("„Offen“ wird zu")).value).toBe("offer");
    vi.mocked(switchListAction).mockResolvedValueOnce(null);
    await send();
    expect(vi.mocked(switchListAction).mock.lastCall![0]).toMatchObject({
      ...{ version: 13, mapping: { a: "offer", b: "won" } },
    });
  });

  it("can leave tasks without a type", async () => {
    vi.mocked(previewListAction).mockResolvedValue({
      preview: {
        version: 1,
        used: [{ id: "t", name: "Fehler", tasks: 2, becomes: "bug" }],
        list: {
          ...{ id: "sales", name: "Sales" },
          entries: [{ id: "bug", name: "Fehler" }],
        },
      },
    });
    vi.mocked(switchListAction).mockResolvedValue(null);
    show({ catalog: "task-types" });
    await choose("Typenliste", "sales");
    await choose("„Fehler“ wird zu", "");
    await send();
    expect(vi.mocked(switchListAction).mock.lastCall![0].mapping).toEqual({
      t: null,
    });
  });
});

describe("the menu of a list", () => {
  it("makes one of the project alone, as long as it has none", async () => {
    vi.mocked(addOwnListAction).mockResolvedValue("Das ging nicht.");
    show();
    expect(await items("Statusliste")).toEqual([
      "Status bearbeiten",
      "Eigene Liste anlegen",
    ]);
    await act(async () =>
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Eigene Liste anlegen" }),
      ),
    );
    expect(addOwnListAction).toHaveBeenCalledWith(
      ...["w", "p", "statuses", "Umbau"],
    );
    expect(screen.getByRole("alert").textContent).toContain("Das ging nicht.");
  });

  it("makes the own one the default of the workspace, under a name that is free", async () => {
    vi.mocked(makeDefaultListAction).mockResolvedValue(null);
    show({ choices: [shared, sales, own], used: own });
    expect(await items("Statusliste")).toEqual([
      "Status bearbeiten",
      "Zum Standard des Workspace machen",
    ]);
    await act(async () =>
      fireEvent.click(
        screen.getByRole("menuitem", {
          name: "Zum Standard des Workspace machen",
        }),
      ),
    );
    expect(screen.getByRole("dialog").textContent).toContain(
      "neue Projekte beginnen mit ihr",
    );
    await send();
    expect(makeDefaultListAction).toHaveBeenCalledWith(
      ...["w", "statuses", "own", 7, "Umbau"],
    );
  });

  it("leaves that out without the right", async () => {
    show({
      ...{ choices: [shared, own], used: own, canManageWorkspace: false },
    });
    expect(await items("Statusliste")).toEqual(["Status bearbeiten"]);
  });
});
