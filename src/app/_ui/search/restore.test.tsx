// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { SEARCH_KINDS } from "@/lib/search/kinds";
import { readSearch, searchFilter, searchGroups, STATE } from "./address";
import type { ShownHit } from "./hit";
import type { RestorePreview, TrashActions } from "./restore";
import type { SearchCounts } from "./address";
import { SearchView } from "./search-view";
import { offerUndo, UndoHost } from "../undo";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
}));
const reload = vi.hoisted(() => vi.fn());
vi.mock("../page-tree-store", () => ({ reloadPlace: reload }));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const deletion: NonNullable<ShownHit["deletion"]> = {
  deletedAt: null,
  deletedOn: "2026-12-20",
  deletedBy: null,
  restorableUntil: null,
  daysLeft: 3,
  below: 0,
  deletedWith: null,
  places: [{ id: "p1", kind: "project", name: "Relaunch" }],
  hiddenPlaces: 0,
  version: 4,
};
const hit = (
  title: string,
  more: Partial<ShownHit> = { deletion },
): ShownHit => ({
  kind: "task",
  id: title,
  shortId: null,
  title,
  titleMatches: [],
  symbol: null,
  parent: null,
  path: null,
  workspace: { id: "w", name: "Werk" },
  place: { id: "p1", kind: "project", name: "Relaunch", archived: false },
  excerpt: null,
  section: null,
  contentState: null,
  updatedOn: "2026-12-20",
  person: null,
  deletion: null,
  message: null,
  ...more,
});

const groups = searchGroups(
  {
    workspaces: [{ id: "w", name: "Werk" }],
    places: [],
    shared: false,
    agents: [],
    labels: [],
  },
  [],
).filter(({ id }) => id !== STATE);

const targets = [
  { id: "p1", kind: "project", name: "Relaunch", shareable: false },
  { id: "p2", kind: "project", name: "Katalog", shareable: true },
  { id: "p3", kind: "project", name: "Zu", shareable: false },
  { id: "t1", kind: "teamspace", name: "Vertrieb", shareable: false },
] as const;

const preview: RestorePreview = {
  status: "preview",
  seen: "s",
  below: 2,
  newReaders: [],
  releasesAssignee: false,
};

function actions() {
  return {
    restore: vi.fn<TrashActions["restore"]>(async () => ({
      status: "restored",
      version: 5,
    })),
    takeBack: vi.fn<TrashActions["takeBack"]>(async () => ({
      ok: true,
      message: "",
    })),
    preview: vi.fn<TrashActions["preview"]>(async () => preview),
    targets: vi.fn<TrashActions["targets"]>(async () => [...targets]),
  };
}

function show(hits: ShownHit[], trashActions = actions()) {
  render(
    <SearchView
      path="/papierkorb"
      loaded={readSearch(
        new URLSearchParams("zustand=archiviert"),
        groups,
        true,
      )}
      groups={groups}
      first={{ items: hits, next: null }}
      counts={
        Object.fromEntries(
          SEARCH_KINDS.map((kind) => [kind, { count: 0, more: false }]),
        ) as SearchCounts
      }
      notes={[]}
      load={vi.fn()}
      today="2026-12-23"
      trashActions={trashActions}
    />,
  );
  return trashActions;
}

const list = () => within(screen.getByRole("list", { name: "Treffer" }));
const settle = () => act(async () => {});
const click = async (element: HTMLElement) => {
  fireEvent.click(element);
  await settle();
};
const restoreButton = (title: string) =>
  list().getByRole("button", { name: `Wiederherstellen: ${title}` });

async function openTargets(title: string) {
  const menu = document.getElementById(
    list()
      .getByRole("button", {
        name: `An anderem Ort wiederherstellen: ${title}`,
      })
      .getAttribute("popovertarget")!,
  )!;
  fireEvent(menu, Object.assign(new Event("toggle"), { newState: "open" }));
  await settle();
  return within(menu);
}

it("is always about what is deleted, whatever the address says", () => {
  const state = readSearch(
    new URLSearchParams("zustand=archiviert"),
    groups,
    true,
  );
  expect(state.filters).toEqual({});
  expect(searchFilter(state, "2026-12-23")).toMatchObject({ deleted: true });
  show([]);
  expect(screen.getByRole("textbox").getAttribute("aria-label")).toBe(
    "Im Papierkorb suchen",
  );
  expect(screen.queryByRole("button", { name: /Zustand/ })).toBeNull();
  expect(screen.getByText("Der Papierkorb ist leer")).toBeDefined();
  expect(
    within(screen.getByRole("group", { name: "Art" }))
      .getAllByRole("button")
      .map(({ textContent }) => textContent),
  ).toEqual([
    "Alles 0",
    "Aufgaben 0",
    "Seiten 0",
    "Boards 0",
    "Dateien 0",
    "Projekte und Teamspaces 0",
    "Bases 0",
  ]);
});

it("offers restoring only for what is deleted", () => {
  show([hit("Weg"), hit("Da", {})]);
  expect(restoreButton("Weg")).toBeDefined();
  expect(
    list().queryByRole("button", { name: /wiederherstellen: Da/i }),
  ).toBeNull();
});

it("offers the places that the kind can go into", async () => {
  show([hit("Aufgabe"), hit("Seite", { kind: "page", deletion })]);
  const names = async (title: string) =>
    (await openTargets(title))
      .getAllByRole("menuitem")
      .map(({ textContent }) => textContent);
  expect(await names("Aufgabe")).toEqual(["Relaunch (bisher)", "Katalog"]);
  expect(await names("Seite")).toEqual([
    "Relaunch (bisher)",
    "Katalog",
    "Zu",
    "Vertrieb",
  ]);
});

it("restores once, says where to and moves on to the next hit", async () => {
  const sent = show([hit("Eins"), hit("Zwei")]);
  const button = restoreButton("Eins");
  fireEvent.click(button);
  fireEvent.click(button);
  await settle();
  expect(sent.restore.mock.calls).toEqual([
    [{ kind: "task", id: "Eins", workspaceId: "w", version: 4 }],
  ]);
  expect(list().queryByText("Eins")).toBeNull();
  expect(document.activeElement!.getAttribute("data-hit")).toBe("Zwei");
  expect(
    screen.getByRole("link", { name: "Öffnen" }).getAttribute("href"),
  ).toBe("/workspaces/w/projekte/p1/aufgaben/Eins");
  expect(screen.getByText(/„Eins“ in „Relaunch“/)).toBeDefined();
});

it("restores a file and leads to it", async () => {
  const sent = actions();
  sent.preview.mockResolvedValue({ ...preview, below: 0, losesAccess: true });
  show([hit("Plan.pdf", { kind: "file", deletion })], sent);
  await click(
    (await openTargets("Plan.pdf")).getByRole("menuitem", { name: "Vertrieb" }),
  );
  expect(screen.getByText("Kommt nach „Vertrieb“.")).toBeDefined();
  expect(
    screen.getByRole("dialog", { name: /wiederherstellen$/ }).textContent,
  ).toContain("sieht sie nicht mehr");
  await click(screen.getByRole("button", { name: "Jetzt wiederherstellen" }));
  expect(sent.restore.mock.calls[0]![0]).toMatchObject({
    kind: "file",
    targetId: "t1",
  });
  const link = screen.getByRole("link", { name: "Öffnen" });
  expect(link.getAttribute("href")).toBe(
    "/workspaces/w/wissen/t1/dateien/Plan.pdf",
  );
});

it("leaves the focus on the message after the last hit", async () => {
  show([hit("Seite", { kind: "page", deletion })]);
  await click(restoreButton("Seite"));
  expect(document.activeElement!.textContent).toContain("wiederhergestellt");
  expect(reload).toHaveBeenCalledWith("p1");
});

it("restores a place as itself with one click", async () => {
  const place = { kind: "base", id: "b", name: "Lager" } as const;
  const trash = show([
    hit("Lager", { ...place, place: { ...place, archived: false }, deletion }),
  ]);
  expect(list().getByRole("listitem").textContent).toContain("Base");
  expect(screen.queryByRole("button", { name: /An anderem Ort/ })).toBeNull();
  await click(restoreButton("Lager"));
  expect(trash.restore).toHaveBeenCalledExactlyOnceWith({
    kind: "base",
    id: "b",
    workspaceId: "w",
    version: 4,
  });
  expect(screen.getByText(/„Lager“\s+wiederhergestellt/)).toBeDefined();
  expect(
    screen.getByRole("link", { name: "Öffnen" }).getAttribute("href"),
  ).toBe("/workspaces/w/bases/b");
});

it.each([
  [[], "Niemand kommt neu dazu."],
  [
    [{ id: "a", name: "Anna", roleName: "Lesen", external: false }],
    "Anna (Lesen)",
  ],
])(
  "shows who gets access before restoring elsewhere",
  async (readers, text) => {
    const sent = actions();
    sent.preview.mockResolvedValue({ ...preview, newReaders: readers });
    show([hit("Eins")], sent);
    await click(
      (await openTargets("Eins")).getByRole("menuitem", { name: "Katalog" }),
    );
    expect(screen.getByText("Kommt nach „Katalog“, mit 2 Unteraufgaben."));
    expect(
      screen.getByRole("dialog", { name: /wiederherstellen$/ }).textContent,
    ).toContain(text);
    expect(sent.restore).not.toHaveBeenCalled();
    await click(screen.getByRole("button", { name: "Jetzt wiederherstellen" }));
    expect(sent.restore.mock.calls[0]![0]).toMatchObject({
      targetId: "p2",
      seen: "s",
    });
    expect(
      screen.queryByRole("dialog", { name: /wiederherstellen$/ }),
    ).toBeNull();
    expect(screen.getByText(/„Eins“ in „Katalog“/)).toBeDefined();
  },
);

it("copies the files that stay behind when that is chosen", async () => {
  const sent = actions();
  const files = {
    moving: 1,
    left: [{ id: "f", name: "Plan.pdf" }],
    leftHidden: 0,
    copyable: 1,
    isTooMuchToCopy: false,
  };
  sent.preview.mockResolvedValue({ ...preview, files });
  show([hit("Eins")], sent);
  await click(
    (await openTargets("Eins")).getByRole("menuitem", { name: "Katalog" }),
  );
  expect(screen.getByText("1 Datei zieht mit.")).toBeDefined();
  expect(screen.getByText("Plan.pdf")).toBeDefined();
  await click(
    screen.getByRole("checkbox", { name: "Für den neuen Ort kopieren" }),
  );
  await click(screen.getByRole("button", { name: "Jetzt wiederherstellen" }));
  expect(sent.restore.mock.calls[0]![0]).toMatchObject({ copyLeft: true });
});

it("says why it was refused and bases the next try on the new version", async () => {
  const sent = actions();
  sent.restore.mockResolvedValueOnce({
    status: "refused",
    message: "Es wurde inzwischen geändert.",
    version: 5,
  });
  show([hit("Eins")], sent);
  await click(restoreButton("Eins"));
  expect(screen.getByText("Es wurde inzwischen geändert.")).toBeDefined();
  await click(restoreButton("Eins"));
  expect(sent.restore.mock.calls[1]![0].version).toBe(5);
});

it("takes away what is not in the trash any more", async () => {
  const sent = actions();
  sent.restore.mockResolvedValue({
    status: "refused",
    message: "Es liegt nicht mehr in deinem Papierkorb.",
    gone: true,
  });
  show([hit("Eins"), hit("Zwei")], sent);
  await click(restoreButton("Eins"));
  expect(list().queryByText("Eins")).toBeNull();
  expect(
    screen.getByText("Es liegt nicht mehr in deinem Papierkorb."),
  ).toBeDefined();
});

it("restores with a swipe and can put it back", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(width < 48rem)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const trash = show([hit("Alt")]);
  render(<UndoHost />);
  const title = document.querySelector("[data-hit]")!;
  const touches = (clientX: number) => ({ touches: [{ clientX, clientY: 0 }] });
  fireEvent.touchStart(title, touches(150));
  fireEvent.touchMove(title, touches(250));
  expect(document.querySelector("[data-swipe-layer]")!.textContent).toBe(
    "Wiederherstellen",
  );
  fireEvent.touchEnd(title, { touches: [] });
  await settle();
  expect(trash.restore).toHaveBeenCalledOnce();
  await click(screen.getByRole("button", { name: "Rückgängig" }));
  expect(trash.takeBack).toHaveBeenCalledExactlyOnceWith({
    kind: "task",
    id: "Alt",
    version: 5,
  });
  offerUndo(null);
});
