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
import { SEARCH_KINDS, type SearchKind } from "@/lib/search/kinds";
import { searchGroups, type SearchState } from "./address";
import type { ShownHit } from "./hit";
import type { HitPage } from "./search-results";
import { SearchView, type SearchCounts } from "./search-view";
import { TYPING_MS } from "./use-search-address";

const router = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const opened = vi.hoisted(() => vi.fn());
vi.mock("next/link", () => ({
  default: ({
    href,
    className,
    children,
    ...rest
  }: React.ComponentProps<"a"> & { prefetch?: boolean }) => (
    <a
      href={href}
      className={className}
      data-hit={(rest as { "data-hit"?: string })["data-hit"]}
      onFocus={rest.onFocus}
      onClick={(event) => {
        event.preventDefault();
        opened(href);
      }}
    >
      {children}
    </a>
  ),
}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
const media = { phone: false };
beforeEach(() => {
  vi.useFakeTimers();
  media.phone = false;
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("width") ? media.phone : true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const hit = (title: string, kind: SearchKind = "task"): ShownHit => ({
  kind,
  id: title,
  shortId: null,
  title,
  titleMatches: [],
  symbol: null,
  parent: null,
  path: null,
  workspace: { id: "w", name: "Werk" },
  place: { id: "p", kind: "project", name: "Relaunch", archived: false },
  excerpt: null,
  section: null,
  contentState: null,
  updatedOn: "2026-12-20",
  person: null,
  deletion: null,
});
const groups = searchGroups({
  workspaces: [{ id: "w", name: "Werk" }],
  places: [],
  shared: false,
  agents: [],
  people: [
    { id: "a", name: "Anna" },
    { id: "b", name: "Bert" },
  ],
  labels: [{ id: "l", name: "Shop", active: true, workspaceId: "w" }],
});
const nothing: SearchState = {
  text: "",
  tab: null,
  filters: {},
  titleOnly: false,
};

const load = vi.fn<(query: string, after: string) => Promise<HitPage | null>>();
function show(
  loaded: Partial<SearchState>,
  hits: ShownHit[],
  {
    next = null,
    count = hits.length,
  }: { next?: string | null; count?: number } = {},
) {
  const view = (state: Partial<SearchState>, first: HitPage, tasks: number) => (
    <SearchView
      path="/suche"
      loaded={{ ...nothing, ...state }}
      groups={groups}
      first={first}
      counts={
        Object.fromEntries(
          SEARCH_KINDS.map((kind) => [
            kind,
            { count: kind === "task" ? tasks : 0, more: tasks > 1000 },
          ]),
        ) as SearchCounts
      }
      notes={[]}
      load={load}
      today="2026-12-23"
      trashActions={{
        restore: vi.fn(),
        takeBack: vi.fn(),
        preview: vi.fn(),
        targets: vi.fn(),
      }}
    />
  );
  const { rerender } = render(view(loaded, { items: hits, next }, count));
  return (state: Partial<SearchState>, items: ShownHit[]) =>
    rerender(view(state, { items, next: null }, items.length));
}
const field = () =>
  screen.getByRole<HTMLInputElement>("textbox", { name: "Alles durchsuchen" });
const type = (value: string) =>
  fireEvent.change(field(), { target: { value } });
const wait = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const key = (name: string) =>
  fireEvent.keyDown(document.activeElement!, { key: name });
const asked = () => router.replace.mock.calls.map(([href]) => href);
const hits = () =>
  screen
    .queryAllByRole("link", { name: /^Aufgabe: / })
    .map(({ textContent }) => textContent!.slice("Aufgabe: ".length));
const status = () => screen.getByRole("status").textContent;

it("searches once somebody pauses typing and keeps the filters", async () => {
  show({ filters: { person: ["a"] } }, [hit("Eins")]);
  type("w");
  await wait(TYPING_MS - 1);
  type("wein");
  await wait(TYPING_MS - 1);
  expect(asked()).toEqual([]);
  await wait(1);
  expect(asked()).toEqual(["/suche?q=wein&person=a"]);
});

it("does not search after somebody has left", async () => {
  show({}, [hit("Eins")]);
  type("wein");
  cleanup();
  await wait(TYPING_MS);
  expect(asked()).toEqual([]);
});

it("keeps what was typed when hits for an earlier input arrive", async () => {
  const arrive = show({}, [hit("Eins")]);
  type("w");
  await wait(TYPING_MS);
  type("wein");
  arrive({ text: "w" }, [hit("Wasser")]);
  expect(field().value).toBe("wein");
  await wait(TYPING_MS);
  expect(asked()).toEqual(["/suche?q=w", "/suche?q=wein"]);
  arrive({ text: "wein" }, [hit("Weinliste")]);
  expect(field().value).toBe("wein");
  expect(hits()).toEqual(["Weinliste"]);
  // An address that nobody typed, such as after going back.
  arrive({ text: "bier" }, [hit("Bier")]);
  expect(field().value).toBe("bier");
});

it("drops further hits of an earlier search", async () => {
  let answer: (page: HitPage) => void = () => {};
  load.mockReturnValue(new Promise((resolve) => (answer = resolve)));
  const arrive = show({ text: "w" }, [hit("Wasser")], { next: "c" });
  fireEvent.click(
    screen.getByRole("button", { name: "Weitere Treffer laden" }),
  );
  expect(load).toHaveBeenCalledWith("?q=w", "c");
  arrive({ text: "wein" }, [hit("Weinliste")]);
  await act(async () => answer({ items: [hit("Wasserwaage")], next: null }));
  expect(hits()).toEqual(["Weinliste"]);
});

it("adds further hits and puts the focus on the first of them", async () => {
  load.mockResolvedValue({ items: [hit("Zwei"), hit("Drei")], next: null });
  show({ text: "w" }, [hit("Eins")], { next: "c", count: 3 });
  fireEvent.click(
    screen.getByRole("button", { name: "Weitere Treffer laden" }),
  );
  await wait();
  expect(hits()).toEqual(["Eins", "Zwei", "Drei"]);
  expect(document.activeElement!.textContent).toBe("Aufgabe: Zwei");
  expect(
    screen.queryByRole("button", { name: "Weitere Treffer laden" }),
  ).toBeNull();
});

it("is operated with the keyboard", async () => {
  show({}, [hit("Eins"), hit("Zwei")]);
  const preview = within(
    screen.getByRole("complementary", { name: "Vorschau" }),
  );
  const chosen = () => preview.getByRole("heading").textContent;
  expect(document.activeElement).toBe(field());
  expect(chosen()).toBe("Eins");
  key("ArrowUp");
  expect(document.activeElement).toBe(field());
  key("ArrowDown");
  key("ArrowDown");
  expect(document.activeElement!.textContent).toBe("Aufgabe: Zwei");
  expect(chosen()).toBe("Zwei");
  key("ArrowDown");
  expect(chosen()).toBe("Zwei");
  key("Home");
  expect(chosen()).toBe("Eins");
  key("End");
  key("ArrowUp");
  key("ArrowUp");
  expect(document.activeElement).toBe(field());
  fireEvent.submit(screen.getByRole("search"));
  expect(opened).toHaveBeenCalledWith("/workspaces/w/projekte/p/aufgaben/Eins");
});

it("does not go into hits that are about to be replaced", () => {
  show({}, [hit("Eins")]);
  type("wein");
  key("ArrowDown");
  expect(document.activeElement).toBe(field());
  expect(asked()).toEqual(["/suche?q=wein"]);
  type("weine");
  fireEvent.submit(screen.getByRole("search"));
  expect(opened).not.toHaveBeenCalled();
  expect(asked()).toEqual(["/suche?q=wein", "/suche?q=weine"]);
});

it("opens nothing with the key of a phone keyboard", () => {
  media.phone = true;
  show({ text: "wein" }, [hit("Eins")]);
  field().focus();
  fireEvent.submit(screen.getByRole("search"));
  expect(opened).not.toHaveBeenCalled();
  expect(document.activeElement).not.toBe(field());
});

it("announces the number of hits, as far as they are counted", () => {
  const arrive = show({ text: "w" }, [hit("Eins")], { count: 1200 });
  expect(status()).toBe("über 1.000 Treffer");
  arrive({ text: "wein" }, [hit("Eins")]);
  expect(status()).toBe("1 Treffer");
  arrive({ text: "qqqq" }, []);
  expect(status()).toBe("Nichts gefunden");
});

it("chooses kinds and filters and takes them back", () => {
  show({ text: "wein", tab: "aufgaben", filters: { person: ["a"] } }, [
    hit("Eins"),
  ]);
  const tabs = within(screen.getByRole("group", { name: "Art" }));
  expect(
    tabs
      .getByRole("button", { name: "Aufgaben 1" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  fireEvent.click(tabs.getByRole("button", { name: "Alles 1" }));
  fireEvent.click(screen.getByRole("button", { name: "Person: Anna" }));
  fireEvent.click(
    screen.getByRole("menuitemcheckbox", { name: "Bert", hidden: true }),
  );
  fireEvent.click(
    screen.getByRole("menuitemradio", { name: "Archiviert", hidden: true }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Nur im Titel" }));
  fireEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
  expect(asked()).toEqual([
    "/suche?q=wein&person=a",
    "/suche?q=wein&art=aufgaben&person=a&person=b",
    "/suche?q=wein&art=aufgaben&person=a&zustand=archiviert",
    "/suche?q=wein&art=aufgaben&person=a&titel=1",
    "/suche?q=wein&art=aufgaben",
  ]);
});

it("offers the trash and fewer filters when nothing is found", () => {
  const arrive = show(
    { text: "qqqq", tab: "aufgaben", filters: { person: ["a"] } },
    [],
  );
  fireEvent.click(
    screen.getByRole("button", { name: "Auch im Papierkorb suchen" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Filter entfernen" }));
  expect(asked()).toEqual([
    "/suche?q=qqqq&person=a&zustand=papierkorb",
    "/suche?q=qqqq&art=aufgaben",
  ]);
  arrive({ filters: { zustand: ["papierkorb"] } }, []);
  expect(screen.getByText("Der Papierkorb ist leer")).toBeTruthy();
  arrive({}, []);
  expect(screen.getByText("Noch nichts da")).toBeTruthy();
});
