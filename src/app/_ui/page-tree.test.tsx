// @vitest-environment happy-dom
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_WAIT_MS, QUIET_MS } from "./follow-changes";
import { PageTree, RevealPage } from "./page-tree";
import { PAGES_PER_PART } from "./page-tree-part";
import { pagesChanged } from "./page-tree-store";
import { renderWithTexts as render } from "../../../tests/intl";

const location = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => ({}),
}));
vi.mock("./page-actions", () => ({ pageAction: vi.fn() }));

/** The pages of the place in the order of their level. */
type Stored = { id: string; title: string; parent: string | null };
let pages: Stored[] = [];
let requests: string[] = [];
let status = 200;
// The store outlives a test, so every test has its own place.
let run = 0;
let place = { kind: "teamspace" as const, id: "" };

function answer(url: URL) {
  if (status !== 200) return new Response("{}", { status });
  const parent = url.searchParams.get("parent");
  if (parent && !pages.some(({ id }) => id === parent)) {
    return new Response("{}", { status: 400 });
  }
  const level = pages.filter((page) => page.parent === parent);
  const from = Number(url.searchParams.get("cursor") ?? 0);
  const to = from + Number(url.searchParams.get("limit"));
  return Response.json({
    data: level.slice(from, to).map(({ id, title }) => ({
      id,
      title,
      version: 1,
      hasChildren: pages.some((page) => page.parent === id),
    })),
    nextCursor: to < level.length ? String(to) : null,
  });
}

const page = (id: string, parent: string | null = null): Stored => ({
  id: `${run}-${id}`,
  title: `Seite ${id}`,
  parent: parent && `${run}-${parent}`,
});
const many = (count: number) =>
  Array.from({ length: count }, (_, i) => page(String(i)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const settle = () => wait(0);
const titles = () =>
  screen
    .getAllByRole("link")
    .map((link) => link.textContent)
    .filter(Boolean);
const fold = (id: string) =>
  screen.getByRole("button", { name: `Unterseiten von Seite ${id}` });
const tree = (props: Partial<Parameters<typeof PageTree>[0]> = {}) => (
  <PageTree workspaceId="w" place={place} canEdit={false} {...props} />
);
async function show(element = tree()) {
  const result = render(element);
  await settle();
  return result;
}

beforeEach(() => {
  run += 1;
  vi.useFakeTimers({ now: run * 3_600_000 });
  place = { kind: "teamspace", id: `place-${run}` };
  pages = [];
  requests = [];
  status = 200;
  location.pathname = "/";
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string) => {
      requests.push(path);
      return answer(new URL(path, "http://test"));
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("PageTree", () => {
  it("shows what the server rendered and loads subpages only when opened", async () => {
    pages = [page("a"), page("b", "a")];
    await show(
      tree({
        first: {
          items: [
            { id: `${run}-a`, title: "Seite a", version: 1, hasChildren: true },
          ],
          next: null,
        },
      }),
    );
    expect(titles()).toEqual(["Seite a"]);
    expect(requests).toEqual([]);
    expect(fold("a").getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(fold("a"));
    await settle();
    expect(fold("a").getAttribute("aria-expanded")).toBe("true");
    expect(titles()).toEqual(["Seite a", "Seite b"]);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain(`/api/v1/teamspaces/${place.id}/pages?`);
    expect(requests[0]).toContain(`parent=${run}-a`);

    fireEvent.click(fold("a"));
    expect(titles()).toEqual(["Seite a"]);
  });

  it("marks the current page and offers a reader no actions", async () => {
    pages = [page("a"), page("b")];
    location.pathname = `/workspaces/w/wissen/${place.id}/seiten/${run}-b`;
    await show();
    expect(
      screen
        .getAllByRole("link")
        .map((link) => link.getAttribute("aria-current")),
    ).toEqual([null, "page"]);
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(document.querySelector("[data-drag-handle]")).toBeNull();
  });

  it("names the last change in an overview, and asks for it again", async () => {
    pages = [page("a")];
    const lastChange = { on: "2026-12-18", at: null, by: null };
    const items = [
      {
        id: `${run}-a`,
        title: "Seite a",
        version: 1,
        hasChildren: false,
        lastChange,
      },
    ];
    await show(tree({ overview: true, first: { items, next: null } }));
    // Somebody may have written since the sidebar loaded the same level.
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("lastChange");
    cleanup();
    vi.stubGlobal("fetch", async () =>
      Response.json({ data: items, nextCursor: null }),
    );
    await show(tree({ overview: true }));
    expect(screen.getByText(/18\.12\.2026/).textContent).toBe(
      "Zuletzt bearbeitet: 18.12.2026",
    );
    cleanup();
    await show();
    expect(screen.queryByText(/18\.12\.2026/)).toBeNull();
  });

  it("loads a long level part by part and keeps its length on a change", async () => {
    pages = many(PAGES_PER_PART * 2 + 50);
    await show();
    expect(titles()).toHaveLength(PAGES_PER_PART);
    const more = () => screen.queryByRole("button", { name: /^Weitere/ });
    fireEvent.click(more()!);
    await settle();
    expect(titles()).toHaveLength(PAGES_PER_PART * 2);

    pages.unshift(page("neu"));
    pagesChanged(place.id);
    await wait(QUIET_MS);
    expect(titles()[0]).toBe("Seite neu");
    expect(titles()).toHaveLength(PAGES_PER_PART * 2);

    fireEvent.click(more()!);
    await settle();
    expect(titles()).toHaveLength(PAGES_PER_PART * 2 + 51);
    expect(more()).toBeNull();
  });

  it("shows a new last page of a level that was shown whole", async () => {
    pages = many(PAGES_PER_PART);
    await show();
    pages.push(page("neu"));
    pagesChanged(null);
    await wait(QUIET_MS);
    expect(titles().at(-1)).toBe("Seite neu");
  });

  it("takes over what others did in every open level, which stay open", async () => {
    pages = [page("a"), page("b", "a"), page("c", "b"), page("d")];
    await show();
    fireEvent.click(fold("a"));
    await settle();
    fireEvent.click(fold("b"));
    await settle();
    expect(titles()).toEqual(["Seite a", "Seite b", "Seite c", "Seite d"]);

    // d gets below b, c another title, a a second subpage.
    pages = [
      page("a"),
      page("b", "a"),
      { ...page("c", "b"), title: "Umbenannt" },
      page("d", "b"),
      page("e", "a"),
    ];
    pagesChanged("another place");
    await wait(MAX_WAIT_MS);
    expect(titles()).toHaveLength(4);
    pagesChanged(place.id);
    await wait(MAX_WAIT_MS);
    expect(titles()).toEqual([
      "Seite a",
      "Seite b",
      "Umbenannt",
      "Seite d",
      "Seite e",
    ]);

    // A page that is gone takes its level along.
    pages = [page("a"), page("e", "a")];
    pagesChanged(place.id);
    await wait(MAX_WAIT_MS);
    expect(titles()).toEqual(["Seite a", "Seite e"]);
  });

  it("makes few requests of many changes", async () => {
    pages = [page("a")];
    await show();
    requests = [];
    for (let t = 0; t < 2 * MAX_WAIT_MS; t += 100) {
      pagesChanged(place.id);
      await wait(100);
    }
    expect(requests.length).toBeLessThanOrEqual(3);
  });

  it("shares a level between two trees of a place", async () => {
    pages = [page("a"), page("b", "a")];
    await show(
      <>
        {tree()}
        {tree()}
      </>,
    );
    expect(requests).toHaveLength(1);
    fireEvent.click(
      screen.getAllByRole("button", { name: "Unterseiten von Seite a" })[0]!,
    );
    await settle();
    expect(titles()).toHaveLength(4);
  });

  it("keeps what it shows when a reload fails, and offers another try", async () => {
    status = 500;
    await show();
    expect(screen.getByRole("alert").textContent).toContain("nicht laden");
    status = 200;
    pages = [page("a")];
    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    await settle();
    expect(titles()).toEqual(["Seite a"]);
    expect(screen.queryByRole("alert")).toBeNull();

    status = 500;
    pagesChanged(place.id);
    await wait(MAX_WAIT_MS);
    expect(titles()).toEqual(["Seite a"]);
    status = 200;
    pages.push(page("b"));
    fireEvent.click(screen.getByRole("button", { name: "Erneut laden" }));
    await settle();
    expect(titles()).toEqual(["Seite a", "Seite b"]);

    // Without access nothing of it may stay.
    status = 404;
    pagesChanged(place.id);
    await wait(MAX_WAIT_MS);
    expect(screen.queryAllByRole("link")).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("Keine Seiten.");
  });
});

describe("RevealPage", () => {
  it("opens the way to the page, far down in its level too", async () => {
    pages = [
      page("oben"),
      ...Array.from({ length: 250 }, (_, i) => page(`u${i}`, "oben")),
    ];
    await show(
      <>
        {tree()}
        <RevealPage
          place={place}
          ancestors={[`${run}-oben`]}
          pageId={`${run}-u249`}
        />
      </>,
    );
    expect(titles().at(-1)).toBe("Seite u249");
  });

  it("brings a page made here into a tree that is shown already", async () => {
    pages = [page("a")];
    const { rerender } = await show();
    pages.push(page("b", "a"));
    rerender(
      <>
        {tree()}
        <RevealPage
          place={place}
          ancestors={[`${run}-a`]}
          pageId={`${run}-b`}
        />
      </>,
    );
    await settle();
    expect(titles()).toEqual(["Seite a", "Seite b"]);
  });
});
