// @vitest-environment happy-dom
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppFrame, type NavWorkspace } from "./app-frame";
import { notificationsRead } from "./unread";

const location = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => ({}),
}));
vi.mock("./page-actions", () => ({ pageAction: vi.fn() }));

const answer = vi.hoisted(() => ({ unread: 0 }));
beforeEach(() => {
  answer.unread = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ unread: answer.unread })),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const workspaces: NavWorkspace[] = [
  {
    id: "w",
    name: "Werk",
    projects: [
      { id: "p", name: "Offen", archived: false },
      { id: "a", name: "Alt", archived: true },
    ],
    teamspaces: [{ id: "t", name: "Handbuch", canEdit: true }],
  },
  { id: "x", name: "Leer", projects: [], teamspaces: [] },
];

function show(pathname: string, list = workspaces) {
  location.pathname = pathname;
  render(
    <AppFrame workspaces={list}>
      <main>Inhalt</main>
    </AppFrame>,
  );
  return within(screen.getByRole("navigation", { name: "Hauptnavigation" }));
}
const currentOf = (element: HTMLElement) =>
  element.getAttribute("aria-current");

describe("AppFrame", () => {
  it("marks the entry and the project of the address", () => {
    const nav = show("/workspaces/w/projekte/p/aufgaben/neu");
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Offen" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Konto" }))).toBeNull();
  });

  it("marks the page itself, and the start page only for itself and workspaces", () => {
    const nav = show("/konto/tokens");
    expect(currentOf(nav.getByRole("link", { name: "Konto" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBeNull();
    cleanup();
    expect(currentOf(show("/").getByRole("link", { name: "Projekte" }))).toBe(
      "page",
    );
  });

  it("gives the teamspace pages to the knowledge entry and the teamspace", () => {
    const nav = show("/workspaces/w/wissen/t/mitglieder");
    expect(currentOf(nav.getByRole("link", { name: "Wissen" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Handbuch" }))).toBe("true");
    expect(currentOf(nav.getByRole("link", { name: "Projekte" }))).toBeNull();
  });

  it("folds out the pages of a teamspace and follows their changes", async () => {
    const streams: string[] = [];
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        constructor(url: string) {
          super();
          streams.push(url);
        }
        close() {}
      },
    );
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
    const nav = show("/konto");
    const fold = nav.getByRole("button", { name: "Seiten von Handbuch" });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(streams).toEqual([]);
    act(() => fold.click());
    const page = await nav.findByRole("link", { name: "Regeln" });
    expect(page.getAttribute("href")).toBe("/workspaces/w/wissen/t/seiten/s");
    expect(streams).toEqual(["/api/v1/workspaces/w/changes/stream"]);
    expect(
      nav
        .getByRole("link", { name: "Seite in Handbuch anlegen" })
        .getAttribute("href"),
    ).toBe("/workspaces/w/wissen/t/seiten/neu");
    cleanup();

    // In a place of the workspace the page itself follows. The tree is still open.
    const inside = show("/workspaces/w/projekte/p");
    expect(await inside.findByRole("link", { name: "Regeln" })).toBeTruthy();
    expect(streams).toHaveLength(1);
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

  it("lists an archived project only while it is open", () => {
    expect(show("/").queryByRole("link", { name: /Alt/ })).toBeNull();
    cleanup();
    const nav = show("/workspaces/w/projekte/a");
    expect(currentOf(nav.getByRole("link", { name: "Alt (archiviert)" }))).toBe(
      "page",
    );
  });

  it("says when there is nothing, and offers a skip link to the content", () => {
    expect(show("/").getByText("Keine Projekte.")).toBeTruthy();
    cleanup();
    const nav = show("/", []);
    expect(nav.getByText("Noch kein Workspace.")).toBeTruthy();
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
});
