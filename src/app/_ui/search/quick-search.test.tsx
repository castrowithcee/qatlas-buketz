// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_KINDS } from "@/lib/search/kinds";
import type { ShownHit } from "./hit";
import { QuickSearch } from "./quick-search";
import { TYPING_MS } from "./use-search-address";

const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

const hit = (id: string, title = id): ShownHit => ({
  kind: "task",
  id,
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
  message: null,
});
const found = (hits: ShownHit[], count = hits.length, people?: object) =>
  Response.json({
    data: hits,
    people,
    counts: Object.fromEntries(
      SEARCH_KINDS.map((kind) => [
        kind,
        { count: kind === "task" ? count : 0, more: false },
      ]),
    ),
  });

/** Every request waits until the test answers it, whether it was given up or not. */
let asked: {
  url: URL;
  signal: AbortSignal;
  answer: (response: Response) => Promise<void>;
}[] = [];
/** Addresses of the links that were followed. */
let followed: string[] = [];
const record = (event: Event) => {
  const link = (event.target as Element).closest("a");
  if (link) followed.push(link.getAttribute("href")!);
  event.preventDefault();
};

beforeEach(() => {
  asked = [];
  followed = [];
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      (path: string, { signal }: { signal: AbortSignal }) =>
        new Promise<Response>((resolve) =>
          asked.push({
            url: new URL(path, "http://x"),
            signal,
            answer: (response) => act(async () => resolve(response)),
          }),
        ),
    ),
  );
  window.addEventListener("click", record);
});
afterEach(() => {
  cleanup();
  window.removeEventListener("click", record);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  router.push.mockClear();
});

const wait = (ms = TYPING_MS) => act(() => vi.advanceTimersByTimeAsync(ms));
const field = () => screen.getByRole("combobox");
const type = async (value: string) => {
  fireEvent.change(field(), { target: { value } });
  await wait();
};
const key = (name: string, more: object = {}) =>
  fireEvent.keyDown(field(), { key: name, ...more });
const options = () => screen.queryAllByRole("option");
const selected = () =>
  document.getElementById(field().getAttribute("aria-activedescendant")!)
    ?.textContent;

async function show() {
  const onClose = vi.fn();
  render(<QuickSearch withWorkspace={false} onClose={onClose} />);
  await wait(0);
  return onClose;
}

describe("QuickSearch", () => {
  it("never shows the answer to an earlier input", async () => {
    await show();
    await type("we");
    await type("wein");
    const [, we, wein] = asked;
    expect(wein!.url.searchParams.get("q")).toBe("wein");
    expect(wein!.url.searchParams.get("limit")).toBe("7");
    expect(we!.signal.aborted).toBe(true);
    await wein!.answer(found([hit("1", "Weinliste")]));
    await we!.answer(found([hit("2", "Werkzeug")]));
    expect(options().map(({ textContent }) => textContent)).toEqual([
      "WeinlisteRelaunch",
    ]);
  });

  it("tells the project it was opened in, where a number alone opens a task", async () => {
    render(
      <QuickSearch projectId="p" withWorkspace={false} onClose={vi.fn()} />,
    );
    await wait(0);
    await type("12");
    expect(asked[1]!.url.searchParams.get("project")).toBe("p");
    await asked[1]!.answer(found([hit("1", "Zwölfte"), hit("2", "12 Stühle")]));
    key("Enter");
    expect(followed).toEqual(["/workspaces/w/projekte/p/aufgaben/1"]);
  });

  it("has people first to whom one can write, and Enter opens the conversation", async () => {
    const onClose = await show();
    expect(asked[0]!.url.searchParams.get("people")).toBeNull();
    await type("ann");
    expect(asked[1]!.url.searchParams.get("people")).toBe("true");
    expect(asked[1]!.url.searchParams.get("writableOnly")).toBe("true");
    const person = {
      id: "a",
      name: "Anna",
      email: null,
      external: false,
      groups: [{ id: "g", name: "Verkauf" }],
      role: "Mitglied",
      places: [
        { id: "p1", kind: "project", name: "Umzug", archived: false },
        { id: "t1", kind: "teamspace", name: "Handbuch", archived: false },
      ],
      placeCount: 2,
      workspace: { id: "w", name: "Werk" },
      managed: false,
    };
    await asked[1]!.answer(
      found([hit("1", "Annahme")], 1, {
        data: [person, { ...person, workspace: { id: "x", name: "Verein" } }],
        count: { count: 5, more: false },
      }),
    );
    expect(options()).toHaveLength(3);
    expect(selected()).toContain("Umzug und Handbuch");
    expect(selected()).toContain("Nachricht schreiben");
    expect(
      screen.getByRole("link", { name: "Alle 6 Treffer und Filter" }),
    ).toBeTruthy();
    key("Enter");
    // A click beside the links does the same.
    fireEvent.click(options()[1]!);
    expect(followed).toEqual([
      "/workspaces/w/chat/mit/a",
      "/workspaces/x/chat/mit/a",
    ]);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("tells in which workspace somebody would be written to", async () => {
    render(<QuickSearch withWorkspace onClose={vi.fn()} />);
    await wait(0);
    await type("ann");
    const person = {
      ...{ id: "a", name: "Anna", email: null, external: false, groups: [] },
      ...{ role: "Mitglied", places: [], placeCount: 0, managed: true },
      workspace: { id: "w", name: "Werk" },
    };
    const people = {
      data: [person, { ...person, workspace: { id: "x", name: "Verein" } }],
      count: { count: 2, more: false },
    };
    await asked[1]!.answer(found([], 0, people));
    expect(options().map(({ textContent }) => textContent)).toEqual([
      expect.stringContaining("Nachricht schreibenWerk"),
      expect.stringContaining("Nachricht schreibenVerein"),
    ]);
  });

  it("shows what changed last, and titles with HTML as text", async () => {
    await show();
    await asked[0]!.answer(found([hit("1", "<img src=x>")]));
    expect(screen.getByText("Zuletzt geändert")).toBeTruthy();
    expect(screen.getByText("<img src=x>")).toBeTruthy();
    expect(document.querySelector("img")).toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("chooses with the arrows and opens with Enter, only for this input", async () => {
    const onClose = await show();
    await type("a");
    await asked[1]!.answer(found([hit("1"), hit("2")]));
    expect(selected()).toContain("1");
    key("ArrowDown");
    key("ArrowDown");
    expect(selected()).toContain("2");
    key("ArrowUp");
    key("ArrowDown");
    fireEvent.change(field(), { target: { value: "ab" } });
    key("Enter");
    expect(options()).toHaveLength(2);
    expect(followed).toEqual([]);
    await wait();
    await asked[2]!.answer(found([hit("3"), hit("4")]));
    expect(selected()).toContain("3");
    key("ArrowDown");
    key("Enter");
    expect(followed).toEqual(["/workspaces/w/projekte/p/aufgaben/4"]);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leads to the search page with the term, and closes with Escape", async () => {
    const onClose = await show();
    await type("wein & brot");
    await asked[1]!.answer(found([hit("1")], 53));
    const path = "/suche?q=wein+%26+brot";
    expect(
      screen
        .getByRole("link", { name: "Alle 53 Treffer und Filter" })
        .getAttribute("href"),
    ).toBe(path);
    key("Enter", { ctrlKey: true });
    expect(router.push).toHaveBeenCalledWith(path);
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("says that nothing is found and where else to look", async () => {
    await show();
    await type("x");
    await asked[1]!.answer(found([]));
    expect(screen.getByText(/auch im Papierkorb suchen/)).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Suche mit Filtern öffnen" }),
    ).toBeTruthy();
  });

  it.each([
    [401, "Sitzung ist abgelaufen"],
    [429, "zu viele Suchanfragen"],
    [500, "nicht erreichbar"],
  ])("tells of status %i instead of no hits", async (status, text) => {
    await show();
    await asked[0]!.answer(new Response("{}", { status }));
    expect(screen.getByText(new RegExp(text))).toBeTruthy();
    expect(screen.queryByText(/Nichts gefunden|Noch nichts/)).toBeNull();
  });
});
