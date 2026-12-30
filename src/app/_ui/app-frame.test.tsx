// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { AppFrame } from "./app-frame";
import { devicePrefs, type DevicePrefs } from "./device-prefs";
import { closeEditors, openEditor, p } from "./editor/test-editor";
import { QUIET_MS } from "./follow-changes";
import type { NavWorkspace } from "./nav-entries";
import { readSymbolAction } from "./symbol-actions";
import { notificationsRead } from "./unread";

const location = vi.hoisted(() => ({ pathname: "/", query: "" }));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => router,
  useSearchParams: () => new URLSearchParams(location.query),
}));
vi.mock("./page-actions", () => ({ pageAction: vi.fn() }));
vi.mock("./symbol-actions", () => ({
  readSymbolAction: vi.fn(),
  saveSymbolAction: vi.fn(),
}));
const projectActions = vi.hoisted(() => ({
  addProjectAction: vi.fn(),
  renameProjectAction: vi.fn(),
  archiveProjectAction: vi.fn(),
}));
vi.mock("@/app/(app)/workspaces/[id]/projekte/actions", () => projectActions);
vi.mock("@/app/(app)/workspaces/[id]/wissen/actions", () => ({
  addTeamspaceAction: vi.fn(),
  renameTeamspaceAction: vi.fn(),
  archiveTeamspaceAction: vi.fn(),
}));

vi.mock("@/app/(app)/workspaces/[id]/bases/actions", () => ({
  addBaseAction: vi.fn(),
  renameBaseAction: vi.fn(),
  archiveBaseAction: vi.fn(),
}));

const answer = vi.hoisted(() => ({
  unread: 0,
  open: [] as number[],
  symbols: {} as object,
  trouble: false,
}));
class FakeSource extends EventTarget {
  static all: FakeSource[] = [];
  constructor(public url: string) {
    super();
    FakeSource.all.push(this);
  }
  close() {}
  send(type: string, data: object = {}) {
    const lastEventId = "c";
    this.dispatchEvent(
      new MessageEvent(type, { data: JSON.stringify(data), lastEventId }),
    );
  }
}
beforeEach(() => {
  answer.unread = 0;
  answer.open = [];
  answer.symbols = {};
  answer.trouble = false;
  FakeSource.all = [];
  vi.stubGlobal("EventSource", FakeSource);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) =>
      // The quick search stays in its failed state here, which has its own tests.
      Response.json(
        path.includes("/task-counts")
          ? { data: answer.open.map((count) => ({ value: null, count })) }
          : path === "/api/symbols"
            ? answer.symbols
            : path === "/api/instance-trouble"
              ? { trouble: answer.trouble }
              : { unread: answer.unread },
        { status: path.includes("/search") ? 503 : 200 },
      ),
    ),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  router.push.mockClear();
  router.refresh.mockClear();
  location.query = "";
  sessionStorage.clear();
  for (const action of Object.values(projectActions)) action.mockReset();
  for (const name of document.cookie.split("; ")) {
    document.cookie = `${name.split("=")[0]}=; Path=/; Max-Age=0`;
  }
});

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});

const rights = {
  canManageMembers: false,
  canManageGroups: false,
  canManageSettings: false,
  canCreate: false,
  canCreateTeamspace: false,
  canCreateBase: false,
  bases: [] as NavWorkspace["bases"],
};
const managed = { version: 3, canManage: true, canEdit: true };

const workspaces: NavWorkspace[] = [
  {
    id: "w",
    name: "Werk",
    ...rights,
    projects: [
      { id: "p", name: "Offen", archived: false, ...managed },
      { id: "a", name: "Alt", archived: true, ...managed },
    ],
    teamspaces: [
      {
        id: "t",
        name: "Handbuch",
        canEdit: true,
        version: 1,
        canManage: false,
      },
    ],
  },
  { id: "x", name: "Leer", ...rights, projects: [], teamspaces: [] },
];

function show(
  pathname: string,
  {
    list = workspaces,
    admin = false,
    hasTotp = true,
    prefs = {},
  }: {
    list?: NavWorkspace[];
    admin?: boolean;
    hasTotp?: boolean;
    prefs?: Partial<DevicePrefs>;
  } = {},
) {
  location.pathname = pathname;
  const frame = () => (
    <AppFrame
      workspaces={list}
      account={{ id: "me", name: "Mira", admin, hasTotp }}
      address="qatlas-one.example"
      symbols={{}}
      prefs={{ ...devicePrefs(() => undefined), ...prefs }}
    >
      <main>Inhalt</main>
      <input aria-label="Eingabe" />
    </AppFrame>
  );
  const view = render(frame());
  const sidebar = within(screen.getByRole("group", { name: "Seitenleiste" }));
  return Object.assign(sidebar, {
    goTo(next: string) {
      location.pathname = next;
      view.rerender(frame());
    },
  });
}
const bar = () => within(screen.getByRole("list", { name: "Menüleiste" }));
const currentOf = (element: HTMLElement) =>
  element.getAttribute("aria-current");

describe("AppFrame", () => {
  it("marks the entry and the project of the address", () => {
    const nav = show("/workspaces/w/projekte/p/aufgaben/neu");
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Offen" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Wissen" }))).toBeNull();
    expect(currentOf(bar().getByRole("link", { name: "Projekte" }))).toBe(
      "true",
    );
  });

  it("leads to the pages of the chosen workspace", () => {
    const nav = show("/hinweise");
    for (const links of [nav, bar()]) {
      expect(
        links.getByRole("link", { name: "Projekte" }).getAttribute("href"),
      ).toBe("/workspaces/w/projekte");
      expect(
        links.getByRole("link", { name: "Wissen" }).getAttribute("href"),
      ).toBe("/workspaces/w/wissen");
      expect(currentOf(links.getByRole("link", { name: "Projekte" }))).toBe(
        null,
      );
    }
  });

  it("gives the teamspace pages to the knowledge entry and the teamspace", () => {
    const nav = show("/workspaces/w/wissen/t/mitglieder");
    expect(currentOf(nav.getByRole("link", { name: "Wissen" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Handbuch" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBeNull();
  });

  it("follows the address, then keeps that choice on this device", () => {
    const nav = show("/hinweise", { prefs: { workspaceId: "x" } });
    expect(nav.getByText("Keine Projekte.")).toBeTruthy();
    expect(nav.queryByRole("link", { name: "Offen" })).toBeNull();
    nav.goTo("/workspaces/w/projekte/p");
    expect(nav.getByRole("link", { name: "Offen" })).toBeTruthy();
    expect(document.cookie).toContain("qatlas-one-workspace=w");
    nav.goTo("/hinweise");
    expect(nav.getByRole("link", { name: "Offen" })).toBeTruthy();
    nav.goTo("/workspaces/x/projekte");
    expect(document.cookie).toContain("qatlas-one-workspace=x");
  });

  it("passes over a workspace the account cannot open", () => {
    const nav = show("/workspaces/fremd/projekte", {
      prefs: { workspaceId: "weg" },
    });
    expect(nav.getByRole("link", { name: "Offen" })).toBeTruthy();
  });

  it("changes the workspace from the menu and offers a new one to the instance admin", () => {
    const nav = show("/");
    expect(nav.queryByRole("menuitem", { name: /anlegen/ })).toBeNull();
    fireEvent.click(
      nav.getByRole("menuitemradio", { name: "Leer", hidden: true }),
    );
    expect(router.push).toHaveBeenCalledWith("/workspaces/x/projekte");
    expect(nav.getByText("Keine Projekte.")).toBeTruthy();
    cleanup();
    fireEvent.click(
      show("/", { admin: true }).getByRole("menuitem", {
        name: "Workspace anlegen",
        hidden: true,
      }),
    );
    expect(router.push).toHaveBeenLastCalledWith("/admin");
  });

  it("links the administration in the foot to its first area, with a right to it alone", () => {
    const link = { name: "Verwaltung" };
    expect(show("/").queryByRole("link", link)).toBeNull();
    cleanup();
    const list = [{ ...workspaces[0]!, canManageMembers: true }];
    expect(
      show("/", { list }).getByRole("link", link).getAttribute("href"),
    ).toBe("/workspaces/w/mitglieder");
  });

  describe("around the areas of a workspace", () => {
    const sidebar = () =>
      within(screen.getByRole("group", { name: "Seitenleiste" }));
    const names = (links: Pick<typeof screen, "getAllByRole">) =>
      links.getAllByRole("link").map(({ textContent }) => textContent);
    const strip = () =>
      screen
        .getAllByRole("link", { name: "Zurück zur App" })
        .find((link) => link.hasAttribute("data-edge-back"))!.parentElement!;
    const openMore = () => {
      fireEvent.click(bar().getByRole("button", { name: /^Mehr/ }));
      return within(screen.getByRole("dialog", { name: "Mehr" }));
    };
    const withRights = (more: Partial<NavWorkspace>) => [
      { ...workspaces[0]!, ...more },
    ];

    it("groups them and has a bar of its own on a phone", () => {
      const list = withRights({
        ...{ canViewUsage: true, canManageMembers: true, canRename: true },
        ...{ canManageGroups: true, canManageRoles: true },
        ...{ canManageSettings: true, canManageCatalogs: true },
      });
      show("/workspaces/w/kataloge/status", { list });
      const all = [
        ...[
          "Übersicht",
          "Mitglieder",
          "Gruppen",
          "Rollen",
          "Zugriffe",
          "Agents",
        ],
        ...["Öffentliche Freigaben", "Persönliche Bereiche", "Allgemein"],
        ...["Felder und Kataloge", "Anweisungen"],
        ...["Schutz vor Bots", "Export"],
      ];
      expect(names(sidebar())).toEqual(["Zurück zur App", ...all]);
      expect(
        names(within(sidebar().getByRole("group", { name: "Einstellungen" }))),
      ).toEqual(all.slice(-5));
      expect(
        currentOf(sidebar().getByRole("link", { name: "Felder und Kataloge" })),
      ).toBe("true");
      expect(sidebar().getByText("Verwaltung")).toBeTruthy();
      expect(sidebar().getByRole("button", { name: "Mira" })).toBeTruthy();
      expect(strip().textContent).toMatch(/Werk.*Verwaltung/);
      expect(names(bar())).toEqual(["Übersicht", "Mitglieder", "Zugriffe"]);
      expect(currentOf(bar().getByRole("button", { name: "Mehr" }))).toBe(
        "true",
      );
      expect(names(openMore())).toEqual([...all, "Persönliche Einstellungen"]);
      expect(screen.queryByText("Nur lesen")).toBeNull();
    });

    it("shows a member what can be read, in the bar of the app", () => {
      const view = show("/workspaces/w/projekte/p");
      const areas = [
        ...["Gruppen", "Felder und Kataloge", "Anweisungen", "Export"],
      ];
      for (const [path, title] of [
        ["gruppen", "Gruppen"],
        ["kataloge/etiketten", "Felder und Kataloge"],
        ["einstellungen/export", "Export"],
      ] as const) {
        view.goTo(`/workspaces/w/${path}`);
        expect(names(sidebar())).toEqual(["Zurück zur App", ...areas]);
        expect(sidebar().getByText("Nur lesen")).toBeTruthy();
        expect(strip().textContent).toMatch(/Werk.*Nur lesen/);
        expect(bar().getByRole("link", { name: "Projekte" })).toBeTruthy();
        const sheet = openMore();
        for (const name of areas) {
          expect(!!currentOf(sheet.getByRole("link", { name })), name).toBe(
            name === title,
          );
        }
        expect(sheet.queryByRole("link", { name: "Verwaltung" })).toBeNull();
        fireEvent.click(sheet.getByRole("button", { name: "Schließen" }));
      }
      expect(screen.queryByText("Verwaltung")).toBeNull();
      // Pages that do not exist for a member have no such frame either.
      view.goTo("/workspaces/w/rollen");
      expect(sidebar().getByRole("link", { name: "Projekte" })).toBeTruthy();
    });

    it("tells apart what somebody with a single right may only read", () => {
      const list = withRights({ canManageGroups: true });
      const view = show("/workspaces/w/gruppen", { list });
      const areas = [
        ...["Gruppen", "Felder und KatalogeNur lesen"],
        ...["AnweisungenNur lesen", "Export"],
      ];
      expect(names(sidebar())).toEqual(["Zurück zur App", ...areas]);
      expect(strip().textContent).toMatch(/Verwaltung$/);
      expect(bar().queryAllByRole("link")).toEqual([]);
      const sheet = openMore();
      expect(names(sheet)).toEqual([...areas, "Persönliche Einstellungen"]);
      fireEvent.click(sheet.getByRole("button", { name: "Schließen" }));
      view.goTo("/workspaces/w/felder");
      expect(strip().textContent).toMatch(/Nur lesen$/);
    });

    it("says so beside a folded sidebar as well", () => {
      const isOnPhonesAlone = () => strip().classList.contains("md:hidden");
      show("/workspaces/w/gruppen");
      expect(isOnPhonesAlone()).toBe(true);
      cleanup();
      show("/workspaces/w/gruppen", { prefs: { collapsed: true } });
      expect(isOnPhonesAlone()).toBe(false);
    });
  });

  it("replaces the sidebar on a settings page and leads back to the app", async () => {
    const list = [{ ...workspaces[0]!, canManageSettings: true }];
    location.query = "darstellung=kanban";
    const view = show("/workspaces/w/projekte/p", { list });
    // The settings have their own sidebar, so it is looked up anew.
    const sidebar = () =>
      within(screen.getByRole("group", { name: "Seitenleiste" }));
    const link = (name: string) => sidebar().getByRole("link", { name });
    const back = () => link("Zurück zur App").getAttribute("href");
    location.query = "";
    view.goTo("/workspaces/w/einstellungen");
    await waitFor(() =>
      expect(back()).toBe("/workspaces/w/projekte/p?darstellung=kanban"),
    );
    expect(sidebar().queryByRole("link", { name: "Projekte" })).toBeNull();
    expect(currentOf(link("Allgemein"))).toBe("page");
    // Nor to an inspected object, which the link would load ahead of time.
    view.goTo("/workspaces/w/einsicht/i");
    view.goTo("/konto/tokens");
    expect(back()).toBe("/workspaces/w/projekte/p?darstellung=kanban");
    expect(currentOf(link("Agents und Tokens"))).toBe("page");
  });

  it("leads from a settings page opened directly to the projects", () => {
    const nav = show("/konto");
    expect(
      nav.getByRole("link", { name: "Zurück zur App" }).getAttribute("href"),
    ).toBe("/workspaces/w/projekte");
  });

  it("changes the width with the arrow keys, within its bounds", () => {
    show("/", { prefs: { width: 470 } });
    const grip = screen.getByRole("separator", {
      name: "Breite der Seitenleiste",
    });
    fireEvent.keyDown(grip, { key: "ArrowRight" });
    expect(grip.getAttribute("aria-valuenow")).toBe("480");
    fireEvent.keyDown(grip, { key: "ArrowLeft" });
    expect(grip.getAttribute("aria-valuenow")).toBe("464");
    expect(document.cookie).toContain("qatlas-one-sidebar-width=464");
  });

  it("folds the sidebar with its button and Strg+B, but not while typing", () => {
    const nav = show("/");
    const expand = () =>
      screen.queryByRole("button", { name: "Seitenleiste ausklappen" });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Eingabe" }), {
      key: "b",
      ctrlKey: true,
    });
    expect(expand()).toBeNull();
    const button = nav.getByRole("button", { name: "Seitenleiste einklappen" });
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(expand());
    expect(document.cookie).toContain("qatlas-one-sidebar-collapsed=1");
    fireEvent.keyDown(document.body, { key: "b", ctrlKey: true });
    expect(expand()).toBeNull();
    expect(document.cookie).toContain("qatlas-one-sidebar-collapsed=0");
  });

  it("leads to the search from the top of the sidebar, and on a phone from the top of Mehr", () => {
    const nav = show("/suche");
    const link = nav.getByRole("link", { name: "Suchen" });
    expect(link.getAttribute("href")).toBe("/suche");
    expect(currentOf(link)).toBe("page");
    const inBar = bar().getAllByRole("listitem");
    expect(inBar.map(({ textContent }) => textContent)).toEqual([
      "Meine Aufgaben",
      "Projekte",
      "Wissen",
      "Chat",
      "Mehr",
    ]);
    const inMore = () => {
      fireEvent.click(bar().getByRole("button", { name: "Mehr" }));
      const sheet = within(screen.getByRole("dialog", { name: "Mehr" }));
      return sheet.getAllByRole("link")[0]!.textContent;
    };
    expect(inMore()).toBe("Suchen");
    // Also for an account without a workspace, which has no chat.
    cleanup();
    expect(
      show("/", { list: [] }).getByRole("link", { name: "Suchen" }),
    ).toBeTruthy();
    expect(bar().queryByRole("link", { name: "Chat" })).toBeNull();
    expect(inMore()).toBe("Suchen");
  });

  it("counts the unread messages of the chat, in the sidebar and on a phone, as they come", async () => {
    const channel = {
      ...{ id: "c", name: "allgemein", kind: "open", general: true },
      ...{ description: "", archived: false, joined: true, canManage: false },
      ...{ memberCount: 2, lastPosition: 5, readPosition: 2, version: 1 },
      ...{ unread: 3, notify: "mentions", counts: true },
    };
    const answers = fetch;
    vi.stubGlobal("fetch", async (path: string) =>
      path.includes("/chat-channels")
        ? Response.json({ data: [channel], nextCursor: null })
        : path.includes("/chat-threads")
          ? // Replies in threads count as well.
            Response.json({ data: [], nextCursor: null, unread: 2 })
          : path.includes("/chat-conversations")
            ? // And conversations with one person.
              Response.json({ data: [], nextCursor: null, unread: 4 })
            : answers(path),
    );
    const nav = show("/workspaces/w/projekte");
    expect(
      await nav.findByRole("link", { name: "Chat , 9 ungelesen" }),
    ).toBeTruthy();
    expect(FakeSource.all).toHaveLength(1);
    act(() =>
      FakeSource.all[0]!.send("chat", {
        channelId: "c",
        changesCursor: "1",
        message: {
          ...{ id: "m", position: 6, version: 1, body: "Neu" },
          author: { type: "account", account: { id: "anna", name: "Anna" } },
          ...{ createdAt: "2026-01-01T00:00:00Z", editedAt: null },
          deletedAt: null,
        },
      }),
    );
    expect(nav.getByRole("link", { name: "Chat , 10 ungelesen" })).toBeTruthy();
    expect(
      bar()
        .getByRole("link", { name: "Chat , 10 ungelesen" })
        .getAttribute("href"),
    ).toBe("/workspaces/w/chat");
  });

  it("opens the quick search from the sidebar, unless a key is held", async () => {
    const nav = show("/");
    const link = nav.getByRole("link", { name: "Suchen" });
    expect(link.textContent).toMatch(/Strg K|⌘ K/);
    // happy-dom would follow the link.
    const stop = (event: Event) => event.preventDefault();
    window.addEventListener("click", stop);
    for (const held of ["ctrlKey", "metaKey", "shiftKey"]) {
      fireEvent.click(link, { [held]: true });
    }
    await act(() => vi.dynamicImportSettled());
    expect(screen.queryByRole("combobox")).toBeNull();
    window.removeEventListener("click", stop);
    expect(fireEvent.click(link)).toBe(false);
    expect(await screen.findByRole("combobox")).toBeTruthy();
  });

  it.each(["/suche", "/konto"])("opens it with Strg+K on %s", async (path) => {
    show(path);
    const input = screen.getByRole("textbox", { name: "Eingabe" });
    fireEvent.keyDown(input, { key: "k", ctrlKey: true });
    const field = await screen.findByRole("combobox");
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(screen.queryByRole("combobox")).toBeNull();
    fireEvent.keyDown(input, { key: "K", metaKey: true });
    expect(await screen.findByRole("combobox")).toBeTruthy();
  });

  it("leaves Strg+K to an editor that takes it", async () => {
    show("/");
    const editor = openEditor([p("Text")]);
    fireEvent.keyDown(editor.view.dom, { key: "k", ctrlKey: true });
    await act(() => vi.dynamicImportSettled());
    expect(screen.queryByRole("combobox")).toBeNull();
    closeEditors();
  });

  it("puts the rest of the phone behind Mehr", async () => {
    answer.unread = 2;
    show("/", { admin: true });
    fireEvent.click(
      await bar().findByRole("button", { name: /^Mehr ?, 2 ungelesen$/ }),
    );
    const sheet = within(screen.getByRole("dialog", { name: "Mehr" }));
    for (const name of [
      /^Hinweise/,
      "Persönliche Einstellungen",
      "Workspace anlegen",
    ]) {
      expect(sheet.getByRole("link", { name })).toBeTruthy();
    }
    expect(sheet.getByRole("button", { name: "Abmelden" })).toBeTruthy();
    fireEvent.click(sheet.getByRole("button", { name: "Leer" }));
    expect(router.push).toHaveBeenCalledWith("/workspaces/x/projekte");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("folds out the pages of a teamspace and follows their changes", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (path: string) =>
        Response.json(
          path.includes("/teamspaces/t/pages")
            ? {
                data: [{ id: "s", title: "Regeln", hasChildren: false }],
                nextCursor: null,
              }
            : { unread: 0 },
        ),
      ),
    );
    const nav = show("/hinweise");
    const fold = nav.getByRole("button", { name: "Seiten von Handbuch" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    act(() => fold.click());
    const page = await nav.findByRole("link", { name: "Regeln" });
    expect(page.getAttribute("href")).toBe("/workspaces/w/wissen/t/seiten/s");
    // The one that also follows the number of open tasks.
    expect(FakeSource.all.map(({ url }) => url)).toEqual([
      "/api/v1/workspaces/w/changes/stream",
    ]);
    expect(
      nav.getByRole("button", { name: "Seite in Handbuch anlegen" }),
    ).toBeTruthy();
    cleanup();

    // The tree is still open.
    const inside = show("/workspaces/w/projekte/p");
    expect(await inside.findByRole("link", { name: "Regeln" })).toBeTruthy();
    cleanup();

    // Only the page is marked, not its teamspace as well.
    const onPage = show("/workspaces/w/wissen/t/seiten/s");
    const marked = await onPage.findByRole("link", { name: "Regeln" });
    expect(currentOf(marked)).toBe("page");
    expect(
      currentOf(onPage.getByRole("link", { name: "Handbuch" })),
    ).toBeNull();
    // The open tree outlives the test.
    act(() =>
      onPage.getByRole("button", { name: "Seiten von Handbuch" }).click(),
    );
    expect(currentOf(onPage.getByRole("link", { name: "Handbuch" }))).toBe(
      "true",
    );
  });

  it("offers only places that the account may edit as targets of a drag", () => {
    const [werk] = workspaces;
    const [open, old] = werk!.projects;
    const [handbook] = werk!.teamspaces;
    const list = [
      {
        ...werk!,
        projects: [
          open!,
          { ...open!, id: "r", name: "Nur lesen", canEdit: false },
          { ...old!, canEdit: false },
        ],
        teamspaces: [
          handbook!,
          { ...handbook!, id: "s", name: "Fremdes", canEdit: false },
        ],
      },
    ];
    show("/workspaces/w/projekte/a", { list });
    expect(
      [...document.querySelectorAll<HTMLElement>("[data-drop-zone]")].map(
        ({ dataset }) => [dataset.dropKind, dataset.dropZone, dataset.dropName],
      ),
    ).toEqual([
      ["project", "p", "Offen"],
      ["teamspace", "t", "Handbuch"],
    ]);
  });

  it("lists the bases with their tables to fold out", () => {
    const [werk] = workspaces;
    const list = [
      {
        ...werk!,
        bases: [
          {
            id: "b",
            name: "Inventar",
            ...managed,
            tables: [{ id: "g", name: "Geräte", description: "", version: 1 }],
          },
        ],
      },
    ];
    const nav = show("/workspaces/w/bases/b/tabellen/g", { list });
    expect(nav.getByRole("link", { name: "Bases" }).getAttribute("href")).toBe(
      "/workspaces/w/bases",
    );
    expect(currentOf(nav.getByRole("link", { name: "Inventar" }))).toBe("true");
    act(() =>
      nav.getByRole("button", { name: "Tabellen von Inventar" }).click(),
    );
    expect(currentOf(nav.getByRole("link", { name: "Geräte" }))).toBe("page");
  });

  it("tells a base in a personal area from one of the team, and offers to hand over the own one", () => {
    const [werk] = workspaces;
    const base = (id: string, name: string, personal?: object) => ({
      ...{ id, name, ...managed, tables: [] },
      ...personal,
    });
    const list = [
      {
        ...werk!,
        personalPlaces: ["o", "s"],
        ownPlaces: ["o"],
        bases: [
          base("t", "Inventar"),
          base("o", "Lesestoff", { personal: { own: true, ownerName: "Mia" } }),
          base("s", "Rezepte", { personal: { own: false, ownerName: "Anna" } }),
        ],
      },
    ];
    const nav = show("/workspaces/w/bases/o", { list });
    const rows = within(
      nav.getByRole("list", { name: "Bases in Werk" }),
    ).getAllByRole("listitem");
    expect(
      rows.map((row) => [
        row.querySelector("[data-tip^=Persönlich]")?.textContent,
        within(row).queryByRole("menuitem", {
          name: "Ans Team übergeben",
          hidden: true,
        }) !== null,
      ]),
    ).toEqual([
      [undefined, false],
      ["Persönlich", true],
      ["Persönlich von Anna", false],
    ]);
  });

  it("lists an archived project only while it is open", () => {
    expect(show("/").queryByRole("link", { name: /Alt/ })).toBeNull();
    cleanup();
    const nav = show("/workspaces/w/projekte/a");
    expect(currentOf(nav.getByRole("link", { name: "Alt (archiviert)" }))).toBe(
      "page",
    );
  });

  it("says when there is nothing, and offers a skip link to the content", () => {
    const nav = show("/", { list: [] });
    expect(nav.getByText("Noch kein Workspace.")).toBeTruthy();
    expect(
      nav.getByRole("link", { name: "Projekte" }).getAttribute("href"),
    ).toBe("/");
    expect(nav.getByRole("link", { name: "Wissen" }).getAttribute("href")).toBe(
      "/wissen",
    );
    expect(nav.queryByRole("link", { name: "Workspace anlegen" })).toBeNull();
    expect(nav.queryByRole("link", { name: "Meine Aufgaben" })).toBeNull();
    const skip = screen.getByRole("link", { name: "Zum Inhalt springen" });
    expect(
      document.querySelector(skip.getAttribute("href")!)?.textContent,
    ).toBe("Inhalt");
  });

  it("tells the unread number at the bell, asked again after reading", async () => {
    answer.unread = 3;
    const nav = show("/");
    expect(
      await nav.findByRole("link", { name: /^Hinweise ?, 3 ungelesen$/ }),
    ).toBeTruthy();
    answer.unread = 100;
    act(() => notificationsRead(["n"]));
    const full = await nav.findByRole("link", {
      name: /^Hinweise ?, mehr als 99 ungelesen$/,
    });
    expect(full.textContent).toContain("99+");
    answer.unread = 0;
    act(() => notificationsRead([]));
    await waitFor(() =>
      expect(nav.getByRole("link", { name: "Hinweise" })).toBeTruthy(),
    );
  });

  it("tells the open tasks of the chosen workspace and follows their changes", async () => {
    const counted = () =>
      vi
        .mocked(fetch)
        .mock.calls.map(([path]) => String(path))
        .filter((path) => path.includes("/task-counts"));
    const link = (links: ReturnType<typeof bar>, name: string | RegExp) =>
      links.findByRole("link", { name });
    answer.open = [2, 1];
    const nav = show("/hinweise");
    expect((await link(nav, "Meine Aufgaben")).getAttribute("href")).toBe(
      "/workspaces/w/aufgaben",
    );
    const [stream] = FakeSource.all;
    act(() => stream!.send("cursor"));
    for (const links of [nav, bar()]) {
      await link(links, /^Meine Aufgaben ?, 3 offen$/);
    }
    // A comment does not change the number, a finished task does.
    const change = { id: "t", projectId: "p", kind: "upsert" };
    act(() => stream!.send("change", { ...change, type: "task_comment" }));
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(counted()).toHaveLength(1);
    answer.open = [2];
    act(() => stream!.send("change", { ...change, type: "task" }));
    await link(nav, /^Meine Aufgaben ?, 2 offen$/);

    answer.open = [];
    nav.goTo("/workspaces/x/projekte");
    await link(nav, "Meine Aufgaben");
    expect(counted().every((path) => path.includes("/workspaces/w/"))).toBe(
      true,
    );
    act(() => FakeSource.all.at(-1)!.send("cursor"));
    await waitFor(() =>
      expect(counted().at(-1)).toContain("/workspaces/x/task-counts?"),
    );
  });

  it("follows the symbols of places and opens the window for one", async () => {
    const nav = show("/workspaces/w/projekte/p");
    const link = nav.getByRole("link", { name: "Offen" });
    expect(link.querySelector("use")).toBeNull();
    const [stream] = FakeSource.all;
    act(() => stream!.send("cursor"));
    answer.symbols = { p: { icon: "wine" } };
    act(() =>
      stream!.send("change", {
        type: "symbol",
        id: "p",
        projectId: "p",
        kind: "upsert",
      }),
    );
    await waitFor(() => expect(link.querySelector("use")).not.toBeNull());

    vi.mocked(readSymbolAction).mockResolvedValue(null);
    fireEvent.click(nav.getByRole("button", { name: "Aktionen für Offen" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Symbol ändern" }));
    expect(
      await screen.findByRole("dialog", { name: "Symbol für „Offen“" }),
    ).toBeDefined();
    expect(readSymbolAction).toHaveBeenCalledWith({ kind: "project", id: "p" });
  });

  it("folds a group, remembers it and keeps what is open visible", () => {
    const nav = show("/workspaces/w/projekte/p");
    const fold = nav.getByRole("button", {
      name: "Projekte auf- oder zuklappen",
    });
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(nav.queryByRole("link", { name: "Offen" })).toBeNull();
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBe("true");
    expect(document.cookie).toContain("qatlas-one-projects-closed=1");
  });

  it("leads to shared pages only where there are some, also without a teamspace", () => {
    const name = "Mit mir geteilt";
    expect(show("/").queryByRole("link", { name })).toBeNull();
    cleanup();
    const list = workspaces.map((one) => ({ ...one, hasShared: true }));
    const nav = show("/workspaces/x/geteilt", { list });
    const link = nav.getByRole("link", { name });
    expect(link.getAttribute("href")).toBe("/workspaces/x/geteilt");
    expect(currentOf(link)).toBe("page");
    expect(currentOf(nav.getByRole("link", { name: "Wissen" }))).toBe("true");
  });

  it("offers in a row menu only what the account may do", () => {
    const nav = show("/");
    const names = (name: string) =>
      within(
        nav.getByRole("menu", { name: `Aktionen für ${name}`, hidden: true }),
      )
        .getAllByRole("menuitem", { hidden: true })
        .map((item) => item.textContent);
    expect(names("Offen")).toEqual([
      "Umbenennen",
      "Symbol ändern",
      "Personen einladen",
      "Einstellungen",
      "Exportieren",
      "Seiten importieren",
      "Link kopieren",
      "Beobachten",
      "Stummschalten",
      "Archivieren",
      "Löschen",
    ]);
    expect(names("Handbuch")).toEqual([
      "Personen",
      "Exportieren",
      "Seiten importieren",
      "Link kopieren",
    ]);
    expect(names("Werk")).toEqual([
      "Gruppen",
      "Felder und Kataloge",
      "Anweisungen",
      "Export",
      "Link kopieren",
    ]);
    cleanup();
    const list = [{ ...workspaces[0]!, canManageMembers: true }];
    const row = show("/", { list }).getByRole("menu", {
      name: "Aktionen für Werk",
      hidden: true,
    });
    expect(
      within(row)
        .getAllByRole("menuitem", { hidden: true })
        .map((item) => item.textContent),
    ).toEqual([
      "Verwaltung",
      "Personen einladen",
      "Gruppen",
      "Felder und Kataloge",
      "Anweisungen",
      "Link kopieren",
    ]);
    expect(
      screen.queryByRole("button", { name: "Neues Projekt anlegen" }),
    ).toBeNull();
  });

  it.each([
    ["elsewhere", "/papierkorb", "access_lost", 1],
    ["that is open", "/workspaces/w/projekte/p", "access_lost", 0],
    ["that is open again", "/workspaces/w/projekte/p", "access_gained", 1],
    ["behind the settings", "/konto", "access_lost", 0],
    // Loading it once more would be noted as opening it.
    [
      "beside an inspected object",
      "/workspaces/w/einsicht/i/seiten/s",
      "access_lost",
      0,
    ],
    ["whose content changed", "/papierkorb", "upsert", 0],
  ])(
    "lists the places anew after a change of one %s",
    async (_, pathname, kind, times) => {
      show(pathname);
      act(() => {
        const source = FakeSource.all.at(-1)!;
        source.send("cursor");
        source.send("change", {
          type: "project",
          id: "p",
          projectId: "p",
          kind,
        });
      });
      await act(() => new Promise((done) => setTimeout(done, QUIET_MS + 50)));
      expect(router.refresh).toHaveBeenCalledTimes(times);
    },
  );

  it("creates a project once and renames it when it is open", async () => {
    projectActions.addProjectAction.mockResolvedValue({
      status: "created",
      id: "n",
      name: "Neues Projekt",
      version: 1,
    });
    const own = [{ ...workspaces[0]!, canCreate: true, projects: [] }];
    const nav = show("/", { list: own });
    expect(
      nav.getByRole("button", { name: "Erstes Projekt anlegen" }),
    ).toBeTruthy();
    const add = nav.getByRole("button", { name: "Neues Projekt anlegen" });
    fireEvent.click(add, { detail: 1 });
    fireEvent.click(add, { detail: 2 });
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/workspaces/w/projekte/n"),
    );
    expect(projectActions.addProjectAction).toHaveBeenCalledTimes(1);
  });

  it("renames on the version it started with and keeps a refusal in the field", async () => {
    projectActions.renameProjectAction.mockResolvedValue({
      tone: "error",
      message: "Das Projekt wurde inzwischen geändert.",
    });
    const nav = show("/");
    fireEvent.click(
      within(
        nav.getByRole("menu", { name: "Aktionen für Offen", hidden: true }),
      ).getByRole("menuitem", { name: "Umbenennen", hidden: true }),
    );
    const field = nav.getByRole("textbox", { name: "Name des Projekts" });
    fireEvent.change(field, { target: { value: "Anders" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect((await nav.findByRole("alert")).textContent).toContain(
      "inzwischen geändert",
    );
    const sent = projectActions.renameProjectAction.mock.calls[0]![1];
    expect(Object.fromEntries(sent)).toEqual({
      projectId: "p",
      version: "3",
      name: "Anders",
    });
  });

  it("leaves what only works with a script out of the server render", () => {
    location.pathname = "/";
    const html = renderToString(
      <AppFrame
        workspaces={[{ ...workspaces[0]!, canCreate: true }]}
        account={{ id: "me", name: "Mira", admin: false }}
        symbols={{}}
        prefs={devicePrefs(() => undefined)}
      >
        {null}
      </AppFrame>,
    );
    expect(html).not.toContain("Aktionen für");
    expect(html).not.toContain("Neues Projekt anlegen");
    expect(html).not.toContain("<kbd");
  });
});

describe("the instance", () => {
  const SWITCH = "Zwischen Arbeiten und Instanz wechseln";
  const sidebar = () =>
    within(screen.getByRole("group", { name: "Seitenleiste" }));
  const areas = () => within(sidebar().getByRole("group", { name: SWITCH }));
  const way = (name: string | RegExp) =>
    areas().getByRole("link", { name }).getAttribute("href");
  const titles = (links: Pick<typeof screen, "getAllByRole">) =>
    links.getAllByRole("link").map(({ textContent }) => textContent);
  const asked = () =>
    vi
      .mocked(fetch)
      .mock.calls.filter(([path]) => path === "/api/instance-trouble").length;

  it("leads to and fro between the last pages of both, also from a phone", () => {
    location.query = "darstellung=kanban";
    const view = show("/workspaces/w/projekte/p", { admin: true });
    expect(currentOf(areas().getByRole("link", { name: "Arbeiten" }))).toBe(
      "true",
    );
    expect(way("Instanz")).toBe("/admin/uebersicht");
    location.query = "suche=mira";
    view.goTo("/admin/konten");
    expect(currentOf(areas().getByRole("link", { name: "Instanz" }))).toBe(
      "true",
    );
    const work = "/workspaces/w/projekte/p?darstellung=kanban";
    expect(way("Arbeiten")).toBe(work);
    expect(
      bar().getByRole("link", { name: "Arbeiten" }).getAttribute("href"),
    ).toBe(work);
    location.query = "";
    view.goTo("/workspaces/w/projekte/p");
    expect(way("Instanz")).toBe("/admin/konten?suche=mira");
    expect(
      bar().getByRole("link", { name: "Instanz" }).getAttribute("href"),
    ).toBe("/admin/konten?suche=mira");
    // Opening it again would be noted.
    view.goTo("/workspaces/w/einsicht/i");
    expect(way("Arbeiten")).toBe("/workspaces/w/projekte/p");
  });

  it("does not follow a stored page of elsewhere", () => {
    sessionStorage.setItem("qatlas-one-last-work:me", "//evil.test/x");
    sessionStorage.setItem(
      "qatlas-one-last-instance:me",
      "/workspaces/w/projekte",
    );
    show("/konto", { admin: true });
    expect(way("Arbeiten")).toBe("/workspaces/w/projekte");
    expect(way("Instanz")).toBe("/admin/uebersicht");
  });

  it("has a frame with its own areas and nothing of a workspace", async () => {
    show("/admin/anmeldung", { admin: true });
    const nav = sidebar();
    expect(titles(nav)).toEqual([
      ...["Arbeiten", "Instanz"],
      ...["Übersicht", "Workspaces", "Konten", "Speicher"],
      ...["Protokoll", "Schutz der Anmeldung", "Virenscan", "Einstellungen"],
    ]);
    expect(
      currentOf(nav.getByRole("link", { name: "Schutz der Anmeldung" })),
    ).toBe("page");
    expect(nav.getByRole("button", { name: "Mira" })).toBeTruthy();
    expect(nav.queryByRole("button", { name: "Werk" })).toBeNull();
    expect(screen.getAllByText("qatlas-one.example")).toHaveLength(2);
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    await act(() => vi.dynamicImportSettled());
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("has a bar of its own on a phone, with every area behind Mehr", () => {
    show("/admin/virenscan", { admin: true });
    expect(titles(bar())).toEqual([
      ...["Übersicht", "Konten", "Protokoll", "Arbeiten"],
    ]);
    const more = bar().getByRole("button", { name: "Mehr" });
    expect(currentOf(more)).toBe("true");
    fireEvent.click(more);
    const sheet = within(screen.getByRole("dialog", { name: "Mehr" }));
    expect(titles(sheet)).toEqual([
      ...["Übersicht", "Workspaces", "Konten", "Speicher"],
      ...["Protokoll", "Schutz der Anmeldung", "Virenscan", "Einstellungen"],
      "Persönliche Einstellungen",
    ]);
    expect(sheet.getByRole("button", { name: "Abmelden" })).toBeTruthy();
  });

  it("is reached from a folded sidebar as well", () => {
    const view = show("/hinweise", { admin: true, prefs: { collapsed: true } });
    expect(
      screen
        .getByRole("link", { name: "Zur Instanzverwaltung" })
        .getAttribute("href"),
    ).toBe("/admin/uebersicht");
    view.goTo("/admin");
    expect(
      screen
        .getByRole("link", { name: "Zurück zum Arbeiten" })
        .getAttribute("href"),
    ).toBe("/hinweise");
  });

  it("is where the own account leads back to, for who came from there", () => {
    const view = show("/workspaces/w/projekte/p", { admin: true });
    const back = (name: string) =>
      sidebar().getByRole("link", { name }).getAttribute("href");
    view.goTo("/admin/protokoll");
    view.goTo("/konto");
    view.goTo("/konto/tokens");
    expect(back("Zurück zur Instanz")).toBe("/admin/protokoll");
    expect(currentOf(areas().getByRole("link", { name: "Instanz" }))).toBe(
      "true",
    );
    view.goTo("/workspaces/w/projekte/p");
    view.goTo("/konto");
    expect(back("Zurück zur App")).toBe("/workspaces/w/projekte/p");
  });

  it("is all there is without a workspace", async () => {
    answer.unread = 2;
    const options = { admin: true, list: [] };
    show("/admin/uebersicht", options);
    expect(screen.queryByRole("group", { name: SWITCH })).toBeNull();
    expect(titles(bar())).toEqual(["Übersicht", "Konten", "Protokoll"]);
    // Nowhere else would this account find them.
    fireEvent.click(
      await sidebar().findByRole("menuitem", {
        name: /^Hinweise ?, 2 ungelesen/,
        hidden: true,
      }),
    );
    expect(router.push).toHaveBeenCalledWith("/hinweise");
    expect(asked()).toBe(0);
    cleanup();
    sessionStorage.clear();
    show("/konto/zwei-faktor", options);
    expect(
      sidebar()
        .getByRole("link", { name: "Zurück zur Instanz" })
        .getAttribute("href"),
    ).toBe("/admin/uebersicht");
  });

  it("tells of a trouble once the page is shown, until it is gone", async () => {
    answer.trouble = true;
    const view = show("/hinweise", {
      admin: true,
      prefs: { collapsed: true },
    });
    expect(document.querySelector("[data-trouble]")).toBeNull();
    const name = /^Instanz ?, Störung$/;
    await waitFor(() => expect(way(name)).toBeTruthy());
    expect(bar().getByRole("link", { name })).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Zur Instanzverwaltung, Störung" }),
    ).toBeTruthy();
    answer.trouble = false;
    view.goTo("/admin/uebersicht");
    await waitFor(() =>
      expect(document.querySelector("[data-trouble]")).toBeNull(),
    );
  });

  it("shows and asks nothing for an account without the right", async () => {
    answer.trouble = true;
    for (const [pathname, list] of [
      ["/hinweise", workspaces],
      ["/admin/uebersicht", workspaces],
      ["/konto", []],
    ] as [string, NavWorkspace[]][]) {
      show(pathname, { list, prefs: { collapsed: true } });
      await act(() => new Promise((done) => setTimeout(done)));
      expect(screen.queryByText(/Instanz/), pathname).toBeNull();
      expect(screen.queryByRole("link", { name: /Instanz/ })).toBeNull();
      expect(document.querySelector("[data-instance]")).toBeNull();
      cleanup();
    }
    // Nor for one that has no second factor yet.
    show("/hinweise", { admin: true, hasTotp: false });
    await act(() => new Promise((done) => setTimeout(done)));
    expect(asked()).toBe(0);
  });
});
