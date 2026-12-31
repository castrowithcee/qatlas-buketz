// @vitest-environment happy-dom
import {
  act,
  cleanup,
  configure,
  fireEvent,
  render,
  screen,
  waitFor,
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
import type { EmbeddedBase } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/load";
import {
  answerFetch,
  entryOf,
  fieldOf,
  first as nameField,
  held,
  resetHeld,
} from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/test-table";
import { dropUnsent } from "@/app/_ui/use-save";
import { baseViewOptionsSchema } from "@/lib/bases/view-options";
import type { Change } from "../follow-changes";
import { LiveBasesInHtml } from "./live-bases";
import { BaseView } from "./base-view";

const server = vi.hoisted(() => ({
  change: vi.fn(),
  create: vi.fn(),
  choices: vi.fn(),
}));
vi.mock(
  "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/actions",
  () => ({
    changePageViewAction: server.change,
    createPageViewAction: server.create,
    loadBaseChoicesAction: server.choices,
  }),
);
vi.mock("@/app/(app)/workspaces/[id]/bases/entry-actions", () => ({}));
const publicBases = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/app/_ui/public-base-actions", () => ({
  loadPageBasesAction: publicBases.load,
}));
const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => router,
  usePathname: () => "/seite",
  useSearchParams: () => new URLSearchParams(),
}));
type Follower = {
  concerns: (change: Partial<Change>) => boolean;
  refresh: () => void;
};
const followers = vi.hoisted(() => new Set<object>());
vi.mock("@/app/_ui/follow-changes", () => ({
  followChanges(follower: Follower) {
    followers.add(follower);
    return { refreshed() {}, stop: () => followers.delete(follower) };
  },
}));

configure({ asyncUtilTimeout: 10_000 });

const BASE = "00000000-0000-4000-8000-000000000001";
const stock = fieldOf("number", { id: "00000000-0000-4000-8000-000000000002" });
/** What the route answers, null when the account does not see the base. */
let base: EmbeddedBase | null;
let asked: URL[];
const shown = (
  kind: "default" | "saved" | "page",
  more: Partial<EmbeddedBase> = {},
): EmbeddedBase => ({
  base: {
    id: BASE,
    workspaceId: "w",
    name: "Lager",
    symbol: null,
    archived: false,
    protection: "none",
  },
  table: { id: "t", name: "Artikel" },
  view: {
    kind,
    id: kind === "default" ? null : "v",
    name: kind === "saved" ? "Knapp" : null,
    version: kind === "default" ? null : 1,
  },
  viewUnavailable: false,
  canEdit: true,
  canChangeView: true,
  accountId: "me",
  maxBytes: 1,
  shown: {
    fields: [nameField, stock],
    options: baseViewOptionsSchema.parse({}),
    presentation: "table",
    missing: [],
    first: {
      stand: { count: held.entries.length, groups: null, moreGroups: false },
      windows: [held.entries],
      people: [],
    },
  },
  ...more,
});
const answerAll = async (input: string) => {
  if (!input.includes("/einbettung")) return answerFetch(input);
  asked.push(new URL(input, "http://qatlas-one.test"));
  return base
    ? Response.json(base)
    : Response.json({ error: "not_found" }, { status: 404 });
};

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
  HTMLElement.prototype.hidePopover = () => {};
});
beforeEach(() => {
  resetHeld();
  held.entries = [entryOf("e1"), entryOf("e2")];
  base = shown("page");
  asked = [];
  vi.stubGlobal("fetch", answerAll);
});
afterEach(() => {
  cleanup();
  dropUnsent();
  for (const mock of [...Object.values(server), ...Object.values(router)]) {
    mock.mockReset();
  }
  vi.unstubAllGlobals();
});

const setView = vi.fn();
const block = (props: Partial<Parameters<typeof BaseView>[0]> = {}) => (
  <BaseView
    workspaceId="w"
    pageId="p"
    baseId={BASE}
    viewId="v"
    name="Lager"
    setView={setView}
    round={0}
    {...props}
  />
);
const sortByStock = async () => {
  await screen.findByRole("rowheader", { name: /Titel e1/ });
  const sorts = document.querySelectorAll('[aria-label="Sortieren"] button');
  fireEvent.click([...sorts].find((it) => it.textContent === stock.name)!);
};

describe("a base in its block", () => {
  it("shows the entries and leads to one in its table, not in the address of the page", async () => {
    render(block());
    const row = await screen.findByRole("rowheader", { name: /Titel e1/ });
    expect(asked).toHaveLength(1);
    expect(asked[0]!.search).toBe("?seite=p&ansicht=v");
    expect(screen.getByRole("link", { name: "Lager" })).toBeTruthy();
    expect(screen.getByText("Artikel · Eigene Ansicht")).toBeTruthy();
    const before = window.location.href;
    fireEvent.click(row.querySelector("button")!);
    expect(router.push).toHaveBeenCalledWith(
      `/workspaces/w/bases/${BASE}/tabellen/t?eintrag=e1`,
    );
    expect(window.location.href).toBe(before);
  });

  it("keeps what is chosen in the view of the place, and names another one that comes of it", async () => {
    server.change.mockResolvedValue({
      status: "done",
      view: { id: "own", version: 1 },
    });
    render(block());
    await sortByStock();
    await waitFor(() => expect(server.change).toHaveBeenCalledTimes(1));
    expect(server.change.mock.lastCall![0]).toMatchObject({
      pageId: "p",
      viewId: "v",
      version: 1,
      query: `?sortierung=${stock.id}`,
    });
    await waitFor(() => expect(setView).toHaveBeenCalledWith("own"));
    expect(screen.queryByText(/Nur in deinem Fenster/)).toBeNull();
    setView.mockReset();
  });

  it("keeps nothing on the page while that is locked, and asks again after that", async () => {
    const { rerender } = render(block({ isPageLocked: true }));
    await sortByStock();
    await screen.findByText(/Nur in deinem Fenster/);
    expect(server.change).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("menuitem", { name: "Andere Ansicht wählen" }),
    ).toBeNull();
    const count = asked.length;
    rerender(block());
    await waitFor(() => expect(asked.length).toBe(count + 1));
  });

  it("keeps what is chosen as soon as it is there", async () => {
    server.change.mockResolvedValue({
      status: "done",
      view: { id: "v", version: 2 },
    });
    render(block());
    // Right after it is drawn, before anything that React does later.
    await new Promise<void>((resolve) => {
      const seen = new MutationObserver(() => {
        const sort = [
          ...document.querySelectorAll('[aria-label="Sortieren"] button'),
        ].find((it) => it.textContent === stock.name);
        if (!sort) return;
        seen.disconnect();
        fireEvent.click(sort);
        resolve();
      });
      seen.observe(document.body, { childList: true, subtree: true });
    });
    await waitFor(() => expect(server.change).toHaveBeenCalledTimes(1));
  });

  it("keeps what is chosen while something is being kept, too", async () => {
    const answers: ((answer: object) => void)[] = [];
    server.change.mockImplementation(
      () => new Promise((resolve) => answers.push(resolve)),
    );
    render(block());
    await sortByStock();
    await waitFor(() => expect(answers).toHaveLength(1));
    const back = document.querySelectorAll('[aria-label="Sortieren"] button');
    fireEvent.click(
      [...back].find((it) => it.textContent === "Eigene Reihenfolge")!,
    );
    const kept = { id: "own", version: 1 };
    await act(async () => answers[0]!({ status: "done", view: kept }));
    await waitFor(() => expect(answers).toHaveLength(2));
    expect(setView).not.toHaveBeenCalled();
    expect(server.change.mock.lastCall![0]).toMatchObject({
      viewId: "own",
      query: "",
    });
    await act(async () =>
      answers[1]!({ status: "done", view: { ...kept, version: 2 } }),
    );
    expect(setView).toHaveBeenCalledWith("own");
    setView.mockReset();
  });

  it("changes a shared view only in this window, and offers one for the place", async () => {
    base = shown("saved");
    server.create.mockResolvedValue({
      status: "done",
      view: { id: "new", version: 1 },
    });
    render(block());
    await sortByStock();
    expect(await screen.findByText(/Nur in deinem Fenster/)).toBeTruthy();
    expect(server.change).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(asked.at(-1)!.searchParams.get("anzeige")).toBe(
        `?sortierung=${stock.id}`,
      ),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Als Ansicht dieser Stelle sichern" }),
    );
    await waitFor(() => expect(setView).toHaveBeenCalledWith("new"));
    setView.mockReset();
  });

  it("offers nothing to keep to who only reads the page", async () => {
    base = shown("page", { canChangeView: false, canEdit: false });
    render(block({ setView: undefined }));
    await sortByStock();
    expect(await screen.findByText(/Nur in deinem Fenster/)).toBeTruthy();
    expect(server.change).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /sichern/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Verwerfen" }));
    await waitFor(() =>
      expect(screen.queryByText(/Nur in deinem Fenster/)).toBeNull(),
    );
    expect(asked.at(-1)!.searchParams.has("anzeige")).toBe(false);
  });

  it("says why a change was not kept", async () => {
    server.change.mockResolvedValue({ status: "refused", message: "Nein." });
    render(block());
    await sortByStock();
    expect(await screen.findByText("Nein.")).toBeTruthy();
    expect(screen.getByText(/Nur in deinem Fenster/)).toBeTruthy();
  });

  it("says in its menu whether everybody reads it, to who may know", async () => {
    const { rerender } = render(block());
    const menu = () =>
      screen.getByRole("button", { name: "Base „Lager“ auf dieser Seite" });
    await screen.findByRole("rowheader", { name: /Titel e1/ });
    fireEvent.click(menu());
    expect(screen.queryByText("Auf der öffentlichen Seite")).toBeNull();
    fireEvent.click(menu());
    base = shown("page", { publicStand: "differs" });
    rerender(block({ round: 1 }));
    expect(
      await screen.findByText("Artikel · Eigene Ansicht · öffentlich"),
    ).toBeTruthy();
    fireEvent.click(menu());
    publicBases.load.mockResolvedValue([]);
    fireEvent.click(screen.getByText("Öffentlich, weicht von der Ansicht ab"));
    await waitFor(() => expect(publicBases.load).toHaveBeenCalledWith("p"));
  });

  it("goes with the right to see it and comes back with it", async () => {
    const { rerender, container } = render(block());
    await screen.findByRole("rowheader", { name: /Titel e1/ });
    base = null;
    rerender(block({ round: 1 }));
    await waitFor(() =>
      expect(container.textContent).toBe("Base: Keine Berechtigung"),
    );
    // Otherwise the page keeps the room of a base for it, see globals.css.
    expect(container.querySelector('[aria-busy="false"]')).toBeTruthy();
    base = shown("page");
    rerender(block({ round: 2 }));
    expect(
      await screen.findByRole("rowheader", { name: /Titel e1/ }),
    ).toBeTruthy();
  });

  it("says what is missing of it", async () => {
    base = shown("default", { table: null, shown: null });
    const { rerender } = render(block());
    expect(await screen.findByText("Noch keine Tabellen")).toBeTruthy();
    const found = shown("default", { viewUnavailable: true });
    base = {
      ...found,
      base: { ...found.base, archived: true },
      shown: {
        ...found.shown!,
        missing: ["die Sortierung"],
        first: "too_slow",
      },
    };
    rerender(block({ round: 1 }));
    expect(
      await screen.findByText("Die Berechnung dauert zu lange"),
    ).toBeTruthy();
    expect(screen.getByText(/Ansicht ist nicht verfügbar/)).toBeTruthy();
    expect(screen.getByText(/die Sortierung/)).toBeTruthy();
    expect(
      screen.getByText("Artikel · Alle Einträge · archiviert"),
    ).toBeTruthy();
  });
});

describe("the bases in the HTML of a page", () => {
  let near: () => void;
  beforeEach(() => {
    const all: ((entries: object[]) => void)[] = [];
    near = () =>
      act(() => all.forEach((seen) => seen([{ isIntersecting: true }])));
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(seen: (entries: object[]) => void) {
          all.push(seen);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  });
  const page = (html: string) => (
    <div>
      <div
        className="page-content"
        dangerouslySetInnerHTML={{ __html: html }}
      />
      <LiveBasesInHtml workspaceId="w" pageId="p" isWaiting={false} />
    </div>
  );
  const figure = `<figure data-block="base" data-base="${BASE}" data-view="v"><p>Base: <a href="/x">Lager</a></p></figure>`;
  const tell = (change: Partial<Change>) =>
    act(() => {
      const kind = "upsert";
      for (const it of [...followers] as Follower[]) {
        if (it.concerns({ kind, ...change })) it.refresh();
      }
    });

  it("load once they come near, and follow what happens to the base", async () => {
    const { rerender } = render(page(figure));
    expect(asked).toHaveLength(0);
    near();
    await screen.findByRole("rowheader", { name: /Titel e1/ });
    expect(asked).toHaveLength(1);
    // The table follows its entries itself.
    tell({ type: "base_entry", id: "e1", baseId: BASE });
    tell({ type: "base_table", id: "t", baseId: "other" });
    expect(asked).toHaveLength(1);
    tell({ type: "base_field", id: "f", baseId: BASE });
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(router.refresh).not.toHaveBeenCalled();

    tell({ type: "base", id: BASE, baseId: BASE, kind: "access_lost" });
    expect(router.refresh).toHaveBeenCalledTimes(1);
    rerender(page("<p data-block=base>Base: Keine Berechtigung</p>"));
    await waitFor(() => expect(screen.queryByRole("group")).toBeNull());
    tell({ type: "base", id: BASE, baseId: BASE, kind: "access_gained" });
    expect(router.refresh).toHaveBeenCalledTimes(2);
  });

  it("can be a form or a button, which follow what they are about", async () => {
    render(
      page(
        `<figure data-block="form" data-base="${BASE}" data-form="f"><p>Formular: <a href="/x">Lager</a></p></figure><figure data-block="button" data-base="${BASE}" data-field="d" data-entry="e1" data-label="Los"><p>Knopf „Los“: <a href="/x">Lager</a></p></figure>`,
      ),
    );
    expect(asked).toHaveLength(0);
    near();
    await screen.findByRole("button", { name: "Los" });
    await waitFor(() => expect(asked).toHaveLength(2));
    const at = `/workspaces/w/bases/${BASE}/einbettung`;
    expect(asked.map((url) => `${url.pathname}${url.search}`)).toEqual([
      `${at}/formular?seite=p&formular=f`,
      `${at}/knopf?feld=d&eintrag=e1`,
    ]);
    tell({ type: "base_entry", id: "e2", baseId: BASE });
    tell({ type: "base_page_form", id: "other", baseId: BASE });
    expect(asked).toHaveLength(2);
    tell({ type: "base_entry", id: "e1", baseId: BASE });
    await waitFor(() => expect(asked).toHaveLength(4));
    tell({ type: "base_page_form", id: "f", baseId: BASE });
    await waitFor(() => expect(asked).toHaveLength(6));
  });

  it("ask nothing of a page without any", () => {
    render(page("<p>Text</p>"));
    tell({ type: "base", id: BASE, baseId: BASE, kind: "access_lost" });
    expect(router.refresh).not.toHaveBeenCalled();
  });
});
