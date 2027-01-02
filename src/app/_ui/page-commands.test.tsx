// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { COPY_ONLY } from "./copy-instead";
import type { PageAnswer } from "./page-actions";
import type { NavWorkspace } from "./nav-entries";
import { OwnPlacesProvider } from "./own-places";
import { PageCommands, PageMenu } from "./page-commands";
import { dropZone } from "./drag";
import { PageTree } from "./page-tree";
import { reloadPlace } from "./page-tree-store";
import { PROPERTY_ASKED } from "./property-ask";
import { offerUndo, UndoHost } from "./undo";
import { renderWithTexts as render } from "../../../tests/intl";

const router = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  refresh: vi.fn(),
}));
const location = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
}));
const pageAction = vi.hoisted(() => vi.fn());
const createPageAction = vi.hoisted(() => vi.fn());
vi.mock("./share-actions", () => ({
  loadSharesAction: async () => ({
    tone: "info",
    message: "",
    list: { shares: [], roles: [], groups: [], takesGroups: true },
  }),
}));
vi.mock("./page-actions", () => ({ createPageAction, pageAction }));

type Stored = {
  id: string;
  title: string;
  version: number;
  parent: string | null;
  protection?: "locked";
};
let pages: Stored[] = [];
/** What the action was asked, and what it answers next. */
let asked: Record<string, FormDataEntryValue>[] = [];
let answer: (form: Record<string, FormDataEntryValue>) => PageAnswer;
let run = 0;
let place = { kind: "teamspace" as const, id: "" };

const page = (
  id: string,
  parent: string | null = null,
  version = 1,
): Stored => ({ id, title: `Seite ${id}`, version, parent });

beforeAll(() => {
  // happy-dom has no popover API.
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  // The store outlives a test, so every test has its own place.
  run += 1;
  place = { kind: "teamspace", id: `ort-${run}` };
  location.pathname = "/";
  asked = [];
  answer = () => ({ status: "done", message: "Erledigt." });
  pageAction.mockImplementation(async (_: unknown, form: FormData) => {
    const fields = Object.fromEntries(form);
    asked.push(fields);
    return answer(fields);
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      const parent = new URL(path, "http://test").searchParams.get("parent");
      return Response.json({
        data: pages
          .filter((one) => one.parent === parent)
          .map(({ id, title, version, protection = "none" }) => ({
            protection,
            id,
            title,
            version,
            hasChildren: pages.some((one) => one.parent === id),
          })),
        nextCursor: null,
      });
    }),
  );
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

const COPY_ANSWER: PageAnswer = {
  status: "copy",
  message: "",
  newReaders: [{ id: "l", name: "Leonie", roleName: "Leser", external: true }],
};
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));
async function show(...stored: Stored[]) {
  pages = stored.map((one) => ({
    ...one,
    id: `${run}${one.id}`,
    parent: one.parent && `${run}${one.parent}`,
  }));
  render(
    <PageCommands workspaceId="w" place={place} canEdit>
      <PageTree workspaceId="w" place={place} canEdit />
    </PageCommands>,
  );
  await settle();
}
const trigger = (id: string) =>
  screen.getByRole("button", { name: `Aktionen für Seite ${id}` });
function openMenu(id: string) {
  trigger(id).focus();
  fireEvent.click(trigger(id));
  return within(screen.getByRole("menu", { name: `Aktionen für Seite ${id}` }));
}
async function choose(id: string, name: string) {
  fireEvent.click(openMenu(id).getByRole("menuitem", { name }));
  await settle();
}
async function submit(name: string) {
  const button = within(screen.getByRole("dialog")).getByRole("button", {
    name,
  });
  fireEvent.submit(button.closest("dialog")!.querySelector("form")!);
  await settle();
}

it("takes what a page can show on its row where the account may edit it", async () => {
  await show(page("a"));
  const zones = () =>
    [...document.querySelectorAll("[data-drop-kind=page]")].map((row) => [
      row.getAttribute("data-drop-zone"),
      row.getAttribute("data-drop-name"),
    ]);
  expect(zones()).toEqual([[`${run}a`, "Seite a"]]);
  cleanup();
  render(<PageTree workspaceId="w" place={place} canEdit={false} />);
  await settle();
  expect(screen.getByRole("link", { name: "Seite a" })).toBeTruthy();
  expect(zones()).toEqual([]);
});

describe("the menu of a page", () => {
  it("holds its items only once it is used", async () => {
    await show(page("a"));
    expect(screen.queryAllByRole("menuitem")).toEqual([]);
    expect(
      openMenu("a")
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Umbenennen",
      "Symbol ändern",
      "Unterseite anlegen",
      "Beobachten",
      "Stummschalten",
      "Nach oben",
      "Nach unten",
      "Einrücken",
      "Ausrücken",
      "Umhängen",
      "An anderen Ort verschieben",
      "Als Archiv exportieren",
      "Löschen",
    ]);
  });

  it("offers handing over in an own place, to places of the team only", async () => {
    pages = [];
    render(
      <OwnPlacesProvider
        workspaces={[
          {
            ownPlaces: [place.id],
            personalPlaces: ["mine"],
          } as unknown as NavWorkspace,
        ]}
      >
        <PageCommands workspaceId="w" place={place} canEdit>
          <PageMenu
            place={place}
            page={{ ...page("a"), hasChildren: false }}
            steps={{}}
            parents={[]}
          />
        </PageCommands>
      </OwnPlacesProvider>,
    );
    answer = () => ({
      status: "places",
      message: "",
      places: [
        { id: "mine", kind: "project", name: "Meins" },
        { id: "q", kind: "teamspace", name: "Lager" },
      ],
    });
    await choose("a", "Ans Team übergeben");
    const dialog = screen.getByRole("dialog", {
      name: "„Seite a“ ans Team übergeben",
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: /^Teamspace oder Projekt:/ }),
    );
    expect(
      screen
        .getAllByRole("menuitemradio")
        .map(({ textContent }) => textContent),
    ).toEqual(["Lager"]);
  });

  it("changes nothing of a locked page, but still moves and deletes it", async () => {
    await show(page("eins"), { ...page("zwei"), protection: "locked" });
    const labels = (id: string) =>
      openMenu(id)
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent);
    const changes = ["Umbenennen", "Symbol ändern"];
    expect(labels("eins")).toEqual(expect.arrayContaining(changes));
    const left = labels("zwei");
    for (const change of changes) expect(left).not.toContain(change);
    expect(left).toEqual(
      labels("eins").filter((label) => !changes.includes(label!)),
    );
    expect(left).toContain("Löschen");
  });

  it("offers nothing that would change a page only others may change", async () => {
    const labels = (mayAddBelow: boolean) => {
      render(
        <PageCommands
          workspaceId="w"
          place={place}
          canEdit
          sharesFrom="Handbuch"
        >
          <PageMenu
            place={place}
            page={{
              ...page("a"),
              hasChildren: false,
              protection: "restricted",
              mayChange: false,
              mayAddBelow,
            }}
            steps={{}}
            parents={[]}
          />
        </PageCommands>,
      );
      const shown = openMenu("a")
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent);
      cleanup();
      return shown;
    };
    const left = [
      "Beobachten",
      "Stummschalten",
      "Teilen",
      "Als Archiv exportieren",
    ];
    expect(labels(false)).toEqual(left);
    expect(labels(true)).toEqual(["Unterseite anlegen", ...left]);
  });

  it("asks the line below the title for a property, only where that can be changed", () => {
    const menu = (canAddProperty: boolean) =>
      render(
        <PageCommands workspaceId="w" place={place} canEdit>
          <PageMenu
            place={place}
            page={{ ...page("a"), hasChildren: false }}
            steps={{}}
            parents={[]}
            canAddProperty={canAddProperty}
          />
        </PageCommands>,
      );
    const item = { name: "Eigenschaft hinzufügen" };
    menu(false);
    expect(openMenu("a").queryByRole("menuitem", item)).toBeNull();
    cleanup();
    const ask = vi.fn();
    window.addEventListener(PROPERTY_ASKED, ask);
    menu(true);
    fireEvent.click(openMenu("a").getByRole("menuitem", item));
    window.removeEventListener(PROPERTY_ASKED, ask);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("offers no other place for a restricted page to who does not manage this one", () => {
    const labels = (mayLeave: boolean) => {
      render(
        <PageCommands workspaceId="w" place={place} canEdit>
          <PageMenu
            place={place}
            page={{ ...page("a"), hasChildren: false, mayLeave }}
            steps={{}}
            parents={[]}
          />
        </PageCommands>,
      );
      const shown = openMenu("a")
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent);
      cleanup();
      return shown;
    };
    const all = labels(true);
    expect(all).toContain("An anderen Ort verschieben");
    expect(labels(false)).toEqual(
      all.filter((it) => it !== "An anderen Ort verschieben"),
    );
  });

  it("offers sharing to who manages the place, also where nothing can be edited", async () => {
    render(
      <PageCommands
        workspaceId="w"
        place={place}
        canEdit={false}
        sharesFrom="Handbuch"
      >
        <PageMenu
          place={place}
          page={{ ...page("a"), hasChildren: false }}
          steps={null}
          parents={[]}
        />
      </PageCommands>,
    );
    expect(
      openMenu("a")
        .getAllByRole("menuitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Beobachten",
      "Stummschalten",
      "Teilen",
      "Als Archiv exportieren",
    ]);
    await choose("a", "Teilen");
    expect(
      screen.getByRole("dialog", { name: "„Seite a“ teilen" }).textContent,
    ).toContain("Alle mit Zugriff auf Handbuch");
  });

  it("downloads the archive of a page, with its subpages if it has any", async () => {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push(this.getAttribute("href")!);
    });
    await show(page("a"), page("a1", "a"), page("b"));
    expect(
      openMenu("b").queryByRole("menuitem", {
        name: "Mit Unterseiten als Archiv exportieren",
      }),
    ).toBeNull();
    await choose("a", "Als Archiv exportieren");
    await choose("a", "Mit Unterseiten als Archiv exportieren");
    const archive = `/api/v1/pages/${run}a/export/archive`;
    expect(saved).toEqual([archive, `${archive}?subpages=true`]);
  });

  it("creates a subpage at once and says why none came", async () => {
    createPageAction.mockResolvedValueOnce({
      status: "refused",
      message: "Dafür fehlt dir die Berechtigung.",
    });
    await show(page("a"));
    await choose("a", "Unterseite anlegen");
    expect(createPageAction).toHaveBeenCalledExactlyOnceWith({
      workspaceId: "w",
      place: { kind: place.kind, id: place.id },
      parentId: `${run}a`,
    });
    expect(screen.getByRole("alert").textContent).toContain(
      "Dafür fehlt dir die Berechtigung.",
    );
    createPageAction.mockResolvedValueOnce({
      status: "created",
      pageId: "n",
      href: "/pages/n",
    });
    await choose("a", "Unterseite anlegen");
    expect(router.push).toHaveBeenCalledWith("/pages/n");
  });

  it("moves one step and names the place in the order", async () => {
    await show(page("a"), page("b"), page("c", null, 4));
    const disabled = (id: string, name: string) =>
      openMenu(id).getByRole<HTMLButtonElement>("menuitem", { name }).disabled;
    expect(disabled("a", "Nach oben")).toBe(true);
    expect(disabled("a", "Nach unten")).toBe(false);
    expect(disabled("c", "Nach unten")).toBe(true);
    await choose("c", "Nach oben");
    await choose("b", "Nach oben");
    await choose("a", "Nach unten");
    expect(asked.map(({ after }) => after)).toEqual([`${run}a`, "", `${run}b`]);
    expect(asked[0]).toEqual({
      intent: "move",
      workspaceId: "w",
      teamspaceId: place.id,
      pageId: `${run}c`,
      version: "4",
      parentId: "",
      after: `${run}a`,
    });
    expect(screen.getByRole("status").textContent).toBe("Erledigt.");
  });

  it("moves a page below the one before it and back behind its parent", async () => {
    await show(page("a"), page("b"), page("b1", "b"), page("b2", "b"));
    fireEvent.click(
      screen.getByRole("button", { name: "Unterseiten von Seite b" }),
    );
    await settle();
    const disabled = (id: string) =>
      ["Einrücken", "Ausrücken"].map(
        (name) =>
          openMenu(id).getByRole<HTMLButtonElement>("menuitem", { name })
            .disabled,
      );
    expect(disabled("a")).toEqual([true, true]);
    expect(disabled("b1")).toEqual([true, false]);

    await choose("b2", "Einrücken");
    expect(asked.at(-1)).toMatchObject({
      intent: "move",
      parentId: `${run}b1`,
    });
    // To the end of the pages below.
    expect(asked.at(-1)).not.toHaveProperty("after");
    await choose("b2", "Ausrücken");
    expect(asked.at(-1)).toMatchObject({ parentId: "", after: `${run}b` });
  });

  it("shows the new order at once and says why something was refused", async () => {
    await show(page("a"), page("b"));
    answer = () => {
      pages.reverse();
      return { status: "refused", message: "Nichts wurde verschoben." };
    };
    await choose("a", "Nach unten");
    expect(screen.getByRole("alert").textContent).toContain(
      "Nichts wurde verschoben.",
    );
    expect(
      screen.getAllByRole("link").map(({ textContent }) => textContent),
    ).toEqual(["Seite b", "Seite a"]);
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("reports a missing answer", async () => {
    await show(page("a"), page("b"));
    pageAction.mockRejectedValue(new Error("network"));
    await choose("a", "Nach unten");
    expect(screen.getByRole("alert").textContent).toContain(
      "Keine Antwort vom Server",
    );
  });
});

describe("the sheets", () => {
  it("keeps the new title through a conflict and saves on top of the other", async () => {
    await show(page("a"));
    await choose("a", "Umbenennen");
    const input = screen.getByRole<HTMLInputElement>("textbox", {
      name: "Titel",
    });
    expect(input.value).toBe("Seite a");
    fireEvent.change(input, { target: { value: "Meiner" } });
    answer = () => ({
      status: "refused",
      message: "Sie heißt jetzt „Anders“.",
      now: { title: "Anders", version: 7 },
    });
    await submit("Speichern");
    expect(screen.getByRole("alert").textContent).toContain("„Anders“");
    expect(input.value).toBe("Meiner");
    answer = () => ({ status: "done", message: "Umbenannt." });
    await submit("Speichern");
    expect(asked.map(({ title, version }) => [title, version])).toEqual([
      ["Meiner", "1"],
      ["Meiner", "7"],
    ]);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger("a"));
  });

  it("offers every page but the moved one and its own as new parent", async () => {
    await show(
      page("a"),
      page("a1", "a"),
      page("a2", "a1"),
      page("b"),
      page("b1", "b"),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Unterseiten von Seite a" }),
    );
    await settle();
    await choose("a1", "Umhängen");
    const dialog = within(screen.getByRole("dialog"));
    const targets = () =>
      dialog
        .getAllByRole<HTMLInputElement>("radio")
        .map(({ labels, disabled }) =>
          [labels![0]!.textContent, disabled && "-"].filter(Boolean).join(" "),
        );
    for (const id of ["a", "b"]) {
      fireEvent.click(
        dialog.getByRole("button", { name: `Unterseiten von Seite ${id}` }),
      );
    }
    await settle();
    expect(targets()).toEqual([
      "Oberste Ebene",
      "Seite a (liegt jetzt hier) -",
      "Seite b",
      "Seite b1",
    ]);

    fireEvent.click(dialog.getByRole("radio", { name: "Seite b1" }));
    answer = () => {
      pages.find(({ id }) => id === `${run}a1`)!.parent = `${run}b1`;
      return { status: "done", message: "Verschoben." };
    };
    await submit("Umhängen");
    expect(asked.at(-1)).toMatchObject({
      intent: "move",
      parentId: `${run}b1`,
    });
    expect(asked.at(-1)).not.toHaveProperty("after");
    // The way there is open, and the focus is on the page, whose row is a new one.
    await settle();
    expect(document.activeElement).toBe(trigger("a1"));
  });

  const files = {
    moving: 2,
    left: [{ id: "f", name: "Plan.pdf" }],
    leftHidden: 1,
    copyable: 1,
    isTooMuchToCopy: false,
  };
  const preview = (
    seen: string,
    pageCount: number,
    message = "",
  ): PageAnswer => ({
    files,
    status: "preview",
    message,
    version: 2,
    seen,
    pages: pageCount,
    newReaders: [
      { id: "u", name: "Leonie", roleName: "Leser", external: true },
    ],
    losingReaders: [],
    publicChange: { ending: 0, hidden: false, opened: false },
    newHistoryReaders: [],
    endingShares: { total: 0, shares: [] },
    unselectableFields: [],
  });

  it("moves to another place only after what that does was shown", async () => {
    await show(page("a"), page("b"));
    location.pathname = `/workspaces/w/wissen/${place.id}/seiten/${run}a`;
    answer = () => ({
      status: "places",
      message: "",
      places: [
        { kind: "project", id: "p", name: "Shop" },
        { kind: "teamspace", id: "q", name: "Lager" },
      ],
    });
    await choose("a", "An anderen Ort verschieben");
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: /^Neuer Ort:/ }));
      fireEvent.click(screen.getByRole("menuitemradio", { name }));
    };
    const asking = asked.length;
    await submit("Weiter");
    expect(screen.getByRole("alert").textContent).toBe(
      "Wähle zuerst einen Ort.",
    );
    expect(asked).toHaveLength(asking);
    fireEvent.click(screen.getByRole("button", { name: /^Neuer Ort:/ }));
    expect(
      screen
        .getAllByRole("menuitemradio")
        .map(({ textContent }) => textContent),
    ).toEqual(["Shop", "Lager"]);
    expect(screen.getByRole("group", { name: "Teamspaces" })).toBeDefined();
    pick("Shop");
    answer = () => preview("s1", 3);
    await submit("Weiter");
    const shown = () => screen.getByRole("region", { name: "Vorschau" });
    expect(shown().textContent).toContain("3 Seiten kommen nach „Shop“");
    expect(shown().textContent).toContain("Leonie (Leser) Extern");
    expect(shown().textContent).toContain("2 Dateien ziehen mit.");
    expect(shown().textContent).toContain("2 Dateien bleiben");
    expect(screen.getByText("Plan.pdf")).toBeDefined();
    const copy = () =>
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: "1 von 2 für den neuen Ort kopieren",
      });
    expect(copy().checked).toBe(false);
    fireEvent.click(copy());

    // The preview belongs to the place it was made for.
    pick("Lager");
    expect(screen.queryByRole("region", { name: "Vorschau" })).toBeNull();
    await submit("Weiter");
    // What was chosen for the other place does not count here.
    expect(copy().checked).toBe(false);
    answer = () => preview("s2", 4, "Es hat sich etwas geändert.");
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({
      intent: "relocate",
      targetId: "q",
      seen: "s1",
      version: "2",
    });
    expect(screen.getByRole("alert").textContent).toContain("etwas geändert");
    expect(shown().textContent).toContain("4 Seiten");
    expect(asked.at(-1)).not.toHaveProperty("copyLeft");
    fireEvent.click(copy());

    answer = () => {
      pages.shift();
      return { status: "done", message: "Liegt dort.", href: "/neu" };
    };
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({
      seen: "s2",
      openPageId: `${run}a`,
      copyLeft: "on",
    });
    expect(router.replace).toHaveBeenCalledWith("/neu");
    await settle();
    expect(screen.queryByRole("link", { name: "Seite a" })).toBeNull();
    // The row is gone, the focus stays at the pages.
    expect(document.activeElement).not.toBe(document.body);
  });

  it("copies to a place it may not be moved to, and says why", async () => {
    await show(page("a"));
    answer = ({ intent }) =>
      intent === "places"
        ? {
            status: "places",
            message: "",
            places: [
              { kind: "personal", id: "mine", name: "Mein Bereich" },
              { kind: "project", id: "p", name: "Shop" },
            ],
          }
        : intent === "copy"
          ? { status: "done", message: "Ist kopiert.", copiedTo: "mine" }
          : COPY_ANSWER;
    await choose("a", "An anderen Ort verschieben");
    const pick = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: /^Neuer Ort:/ }));
      fireEvent.click(screen.getByRole("menuitemradio", { name }));
    };
    pick("Mein Bereich");
    await submit("Weiter");
    const sheet = screen.getByRole("dialog", { name: "„Seite a“ kopieren" });
    expect(sheet.textContent).toContain(COPY_ONLY);
    expect(sheet.textContent).toContain("Leonie (Leser) Extern");
    expect(
      within(sheet).queryByRole("button", { name: /verschieben/i }),
    ).toBeNull();
    // It is about this place alone.
    pick("Shop");
    expect(sheet.textContent).not.toContain(COPY_ONLY);
    within(sheet).getByRole("button", { name: "Weiter" });
    pick("Mein Bereich");
    await submit("Kopieren");
    expect(asked.at(-1)).toMatchObject({ intent: "copy", targetId: "mine" });
    expect(screen.queryByRole("dialog")).toBeNull();
    screen.getByText("Ist kopiert.");
    // It still lies here.
    screen.getByRole("link", { name: "Seite a" });
  });
});

describe("deleting a page", () => {
  const undoBar = () => render(<UndoHost />);

  it("goes at once without subpages and comes back with the undo", async () => {
    await show(page("a"), page("b", null, 3));
    undoBar();
    answer = () => {
      pages.pop();
      return { status: "done", message: "„Seite b“ gelöscht.", deleted: 4 };
    };
    await choose("b", "Löschen");
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ intent: "remove", version: "3" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("link", { name: "Seite b" })).toBeNull();
    // Not lost with the row.
    expect(document.activeElement).not.toBe(document.body);

    answer = () => {
      pages.push({ ...page("b", null, 5), id: `${run}b` });
      return { status: "done", message: "Wieder da." };
    };
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await settle();
    expect(asked.at(-1)).toMatchObject({
      intent: "restore",
      pageId: `${run}b`,
      version: "4",
    });
    expect(screen.getByText("Wieder da.")).toBeDefined();
    expect(screen.getByRole("link", { name: "Seite b" })).toBeDefined();
  });

  it("asks before subpages go along, again when their number changed", async () => {
    await show(page("a"), page("a1", "a"));
    location.pathname = `/workspaces/w/wissen/${place.id}/seiten/${run}a1/verlauf`;
    answer = () => ({
      status: "deletion",
      message: "",
      subpages: 1,
      until: "22.01.27, 09:00",
    });
    await choose("a", "Löschen");
    const dialog = () => screen.getByRole("dialog").textContent;
    expect(dialog()).toContain("1 Unterseite geht mit.");
    expect(dialog()).toContain("Bis 22.01.27, 09:00");
    answer = () => ({
      status: "deletion",
      message: "Hat sich geändert.",
      subpages: 2,
      until: null,
    });
    await submit("Löschen");
    expect(dialog()).toContain("Hat sich geändert.");
    // Somebody changed it: the next try is on top of that.
    answer = () => ({
      status: "refused",
      message: "Inzwischen geändert.",
      now: { title: "Seite a", version: 6 },
    });
    await submit("Löschen");
    expect(dialog()).toContain("Inzwischen geändert.");
    answer = () => ({
      status: "done",
      message: "Weg.",
      deleted: 2,
      href: "/oben",
    });
    await submit("Löschen");
    expect(asked.map(({ subpages }) => subpages)).toEqual([
      undefined,
      "1",
      "2",
      "2",
    ]);
    expect(asked.at(-1)).toMatchObject({
      openPageId: `${run}a1`,
      version: "6",
    });
    expect(router.replace).toHaveBeenCalledWith("/oben");
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("dragging a page", () => {
  const goal = () => ({ kind: "project" as const, id: `ziel-${run}` });
  /** With a project as in the sidebar. Every row is as high as the box of its page. */
  async function open(...stored: Stored[]) {
    await show(...stored);
    render(
      <>
        <div data-testid="goal" {...dropZone({ ...goal(), name: "Shop" })} />
        <div
          data-testid="table"
          {...dropZone({ kind: "base", id: "t", name: "Tabelle" })}
        />
        <div data-testid="own" {...dropZone({ ...place, name: "Lager" })} />
        <UndoHost />
      </>,
    );
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const rows = [...document.querySelectorAll("[data-drag-row]")];
        const own = this.hasAttribute("data-drag-row")
          ? [this]
          : [...this.querySelectorAll("[data-drag-row]")];
        const top = rows.indexOf(own[0]!) * 40;
        return new DOMRect(0, top, 200, own.length * 40);
      },
    );
  }
  const row = (id: string) =>
    document.querySelector(`[data-drag-item="${run}${id}"]`)!;
  /** Returns what stands at the target. Null: nothing is marked. */
  function drag(id: string, to: Element, clientY = 0) {
    const at = { pointerId: 1, clientX: 10, clientY };
    fireEvent.pointerDown(row(id).querySelector("[data-drag-handle]")!, {
      ...at,
      button: 0,
      clientY: -20,
    });
    vi.spyOn(document, "elementFromPoint").mockReturnValue(to);
    fireEvent.pointerMove(window, at);
    return document.querySelector("[data-drag-line]")?.textContent ?? null;
  }
  async function release() {
    fireEvent.pointerUp(window, { pointerId: 1 });
    await settle();
  }
  const said = () =>
    screen
      .getAllByRole("status")
      .map(({ textContent }) => textContent)
      .join(" ");
  const from = (
    parentId: string | null,
    after: string | null,
    files: string[] = [],
  ) => ({ parentId, after, place, files });

  it("names what a drop does, and marks only what takes the page", async () => {
    await open(page("a"), page("a1", "a"), page("b"));
    fireEvent.click(
      screen.getByRole("button", { name: "Unterseiten von Seite a" }),
    );
    await settle();
    const target = (id: string) => screen.getByTestId(id);
    const cancel = () => fireEvent.keyDown(window, { key: "Escape" });
    // Rows: a 0 to 40, a1 to 80, b to 120.
    for (const [id, to, y, text] of [
      ["a1", target("goal"), 0, "Nach „Shop“ verschieben"],
      ["a1", target("own"), 0, "Auf die oberste Ebene verschieben"],
      ["a1", target("table"), 0, null],
      ["a", target("own"), 0, null],
      ["b", row("a"), 20, "Unter „Seite a“ verschieben"],
      ["b", row("a"), 2, ""],
      // Into the page it is in, and below itself.
      ["a1", row("a"), 20, null],
      ["a", row("a1"), 60, null],
    ] as const) {
      expect(drag(id, to, y), `${id} ${text}`).toBe(text);
      cancel();
    }
    expect(asked).toEqual([]);
  });

  it("moves at once when nobody sees more or less, and takes it back", async () => {
    await open(page("a"), page("b"));
    answer = () => ({
      status: "done",
      message: "Liegt in „Shop“.",
      from: from(null, `${run}a`, ["f1", "f2"]),
    });
    drag("b", screen.getByTestId("goal"));
    await release();
    expect(asked).toEqual([
      {
        intent: "drop",
        workspaceId: "w",
        teamspaceId: place.id,
        pageId: `${run}b`,
        version: "1",
        targetId: goal().id,
        parentId: "",
      },
    ]);
    expect(said()).toContain("Liegt in „Shop“.");

    answer = () => ({ status: "done", message: "Wieder da." });
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await settle();
    expect(asked[1]).toEqual({
      intent: "back",
      workspaceId: "w",
      projectId: goal().id,
      pageId: `${run}b`,
      movedTo: "",
      targetId: place.id,
      parentId: "",
      after: `${run}a`,
      files: "f1,f2",
    });
    expect(said()).toContain("Wieder da.");
  });

  it("asks first when somebody else would see it", async () => {
    await open(page("a"));
    answer = () => ({
      status: "preview",
      message: "",
      version: 2,
      seen: "s1",
      pages: 1,
      newReaders: [],
      publicChange: { ending: 0, hidden: false, opened: false },
      endingShares: { total: 2, shares: [] },
      unselectableFields: [
        { id: "f", name: "Etat" },
        { id: "g", name: "Stand" },
      ],
      losingReaders: [],
      newHistoryReaders: [],
      files: {
        moving: 0,
        left: [],
        leftHidden: 0,
        copyable: 0,
        isTooMuchToCopy: false,
      },
    });
    drag("a", screen.getByTestId("goal"));
    await release();
    const preview = screen.getByRole("region", { name: "Vorschau" });
    expect(preview.textContent).toContain("2 Freigaben");
    expect(preview.textContent).toContain(
      "Die Felder „Etat“, „Stand“ gehören zum bisherigen Projekt.",
    );
    // Whoever has a share does lose the page.
    expect(preview.textContent).not.toContain("Niemand verliert");
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
    answer = () => ({
      status: "done",
      message: "Liegt in „Shop“.",
      from: from(null, null),
    });
    await submit("Jetzt verschieben");
    expect(asked.at(-1)).toMatchObject({
      intent: "relocate",
      targetId: goal().id,
      parentId: "",
      seen: "s1",
      version: "2",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("button", { name: "Rückgängig" })).not.toBeNull();
  });

  it("offers a copy where it may not be moved, below the same page", async () => {
    await open(page("a"));
    answer = ({ intent }) =>
      intent === "copy"
        ? { status: "done", message: "Ist kopiert.", copiedTo: goal().id }
        : COPY_ANSWER;
    drag("a", screen.getByTestId("goal"));
    await release();
    const sheet = screen.getByRole("dialog", { name: "„Seite a“ kopieren" });
    expect(sheet.textContent).toContain(COPY_ONLY);
    await submit("Kopieren");
    expect(asked.map(({ intent }) => intent)).toEqual(["drop", "copy"]);
    expect(asked[1]).toMatchObject({ targetId: goal().id, parentId: "" });
    screen.getByText("Ist kopiert.");
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();
  });

  it("offers the way back also after a drop within the place", async () => {
    await open(page("a"), page("b"));
    answer = () => ({
      status: "done",
      message: "Verschoben.",
      from: from(null, `${run}a`),
    });
    expect(drag("b", row("a"), 20)).toBe("Unter „Seite a“ verschieben");
    await release();
    expect(asked[0]).toMatchObject({ intent: "move", parentId: `${run}a` });
    fireEvent.click(screen.getByRole("button", { name: "Rückgängig" }));
    await settle();
    expect(asked[1]).toMatchObject({
      intent: "back",
      teamspaceId: place.id,
      movedTo: `${run}a`,
      targetId: place.id,
    });
  });

  it("says why nothing happened, also when the page is gone meanwhile", async () => {
    await open(page("a"), page("b"));
    answer = () => ({ status: "refused", message: "Kein Recht mehr." });
    drag("b", screen.getByTestId("goal"));
    await release();
    expect(screen.getByRole("alert").textContent).toContain("Kein Recht mehr.");
    expect(screen.queryByRole("button", { name: "Rückgängig" })).toBeNull();

    // Away from the edge, where it would scroll without end.
    drag("b", screen.getByTestId("goal"), 300);
    pages = pages.slice(0, 1);
    await act(async () => reloadPlace(place.id));
    await settle();
    await release();
    expect(asked).toHaveLength(1);
    expect(screen.getByRole("alert").textContent).toContain(
      "gibt es hier nicht mehr",
    );
  });
});
