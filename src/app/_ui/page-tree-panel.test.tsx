// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageTreeButton, PageTreePanel } from "./page-tree-panel";
import { renderWithTexts as render } from "../../../tests/intl";

const location = vi.hoisted(() => ({
  pathname: "/a",
  segment: null as string | null,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => location.pathname,
  useRouter: () => ({}),
  useSelectedLayoutSegment: () => location.segment,
}));
vi.mock("./page-actions", () => ({ pageAction: vi.fn() }));

const page = { id: "s", title: "Eins", version: 1, hasChildren: false };
const first = { items: [page], next: null };

beforeEach(() => {
  location.pathname = "/a";
  location.segment = "s";
  vi.stubGlobal("fetch", async () =>
    Response.json({ data: [page], nextCursor: null }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  document.cookie = "qatlas-one-page-tree-closed=; Path=/; Max-Age=0";
});

const settle = () => act(() => new Promise((done) => setTimeout(done, 0)));
const panel = (hasColumn: boolean, canEdit = true) => (
  <PageTreePanel
    workspaceId="w"
    place={{ kind: "project", id: "p", name: "Dach" }}
    canEdit={canEdit}
    canShare={false}
    column={hasColumn ? { first, isOpen: true } : null}
  >
    {location.segment === null ? <p>Liste</p> : <PageTreeButton />}
  </PageTreePanel>
);
const column = () => screen.queryByRole("complementary");

describe("PageTreePanel", () => {
  it("shows the tree beside a page and remembers when it was folded", async () => {
    render(panel(true));
    await settle();
    const tree = within(column()!);
    expect(tree.getByRole("link", { name: "Eins" })).toBeTruthy();
    expect(tree.getByRole("button", { name: /^Neue Seite/ })).toBeTruthy();
    const button = screen.getByRole("button", { name: "Seitenbaum" });
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(button);
    expect(column()).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.cookie).toContain("qatlas-one-page-tree-closed=1");
    fireEvent.click(button);
    expect(document.cookie).toContain("qatlas-one-page-tree-closed=0");
  });

  it("stays away from the list of all pages", () => {
    location.segment = null;
    render(panel(true));
    expect(screen.getByText("Liste")).toBeTruthy();
    expect(column()).toBeNull();
  });

  it("opens the tree in a sheet that the next page closes", async () => {
    const { rerender } = render(panel(false, false));
    expect(column()).toBeNull();
    expect(screen.queryByRole("button", { name: "Seitenbaum" })).toBeNull();
    const open = () =>
      fireEvent.click(screen.getByRole("button", { name: "Seiten zeigen" }));
    open();
    await settle();
    const sheet = within(screen.getByRole("dialog", { name: "Dach" }));
    expect(sheet.getByRole("link", { name: "Eins" })).toBeTruthy();
    // A reader gets no way to change anything.
    expect(sheet.queryByRole("link", { name: /^Neue Seite/ })).toBeNull();
    expect(sheet.queryByRole("button", { name: /^Aktionen/ })).toBeNull();

    location.pathname = "/b";
    rerender(panel(false, false));
    expect(screen.queryByRole("dialog")).toBeNull();
    location.pathname = "/a";
    rerender(panel(false, false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
