// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  getBaseApp,
  listBaseAppsWithUse,
  type BaseApp,
  type ListedBaseApp,
} from "@/lib/apps";
import EntryPage from "./[appId]/page";
import { AppList } from "./app-list";
import { createAppAction } from "./actions";
import AppsPage from "./page";
import { selectOf } from "@/app/_ui/select-test";

vi.mock("@/lib/apps", () => ({
  getBaseApp: vi.fn(),
  listBaseAppsWithUse: vi.fn(),
  listTemplateTables: async () => [
    { id: "t", name: "Weine", lacks: {} },
    { id: "k", name: "Kunden", lacks: { board: "lanes" } },
  ],
}));
const rights = vi.hoisted(() => ({ canManage: false, archived: false }));
vi.mock("../base", () => ({
  requireBase: async () => ({
    actor: { accountId: "a" },
    base: { archived: rights.archived },
    canManage: rights.canManage,
  }),
}));
vi.mock("./actions", () => ({ createAppAction: vi.fn() }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  notFound: () => {
    throw new Error("404");
  },
  redirect: (to: string) => {
    throw new Error(to);
  },
}));
vi.mock("@/app/_ui/apps/access-sheet", () => ({
  AppAccessSheet: ({ app }: { app: { name: string } }) => (
    <p>Fenster für {app.name}</p>
  ),
}));

const NOW = "2026-12-23T12:00:00.000Z";
const lager: ListedBaseApp = {
  id: "l",
  name: "Lager",
  icon: "warehouse",
  color: "#2e7d4f",
  address: "lager",
  pageCount: 3,
  publishedAt: "2026-12-22T16:20:00.000Z",
  management: null,
};
const UNUSED = {
  ...{ isDraftNewer: false, holders: [], holderCount: 0 },
  publicly: null,
};
const account = (name: string) => ({
  kind: "account" as const,
  id: name,
  name,
  email: `${name}@example.test`,
  external: false,
});
const listed = (items: ListedBaseApp[], next = false) =>
  vi.mocked(listBaseAppsWithUse).mockResolvedValue({
    items,
    next: next
      ? { position: "2", id: "0197a000-0000-7000-8000-000000000001" }
      : null,
  });
const page = async (nach?: string) =>
  (await AppsPage({
    params: Promise.resolve({ id: "w", baseId: "b" }),
    searchParams: Promise.resolve({ nach }),
  })) as ReactElement;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("lists for a reader what can be opened, and hands over nothing else", async () => {
  listed([
    lager,
    { ...lager, id: "p", address: null, name: "Portal", pageCount: 1 },
  ]);
  const shown = await page();
  render(shown);
  const [first, second] = screen.getAllByRole("listitem");
  expect(first!.textContent).toBe(
    "Lager3 SeitenVeröffentlicht: Gestern, 17:20",
  );
  expect(second!.textContent).toContain("1 Seite");
  expect(screen.getByRole("link", { name: "Lager" }).getAttribute("href")).toBe(
    "/a/lager",
  );
  expect(screen.queryByRole("button")).toBeNull();
  // What reaches the browser beside the text, too.
  const [, list] = (
    shown as ReactElement<{ children: ReactElement<{ children: unknown }>[] }>
  ).props.children;
  expect(JSON.stringify(list!.props.children)).not.toMatch(
    /manage|draft|holder|version/i,
  );
});

it("tells who manages the base about drafts and who has access", async () => {
  listed([
    {
      ...lager,
      management: {
        isDraftNewer: true,
        holders: [
          account("Miriam"),
          { kind: "group", id: "g", name: "Lager", memberCount: 2 },
          {
            kind: "invitation",
            email: "neu@example.test",
            expiresAt: NOW,
            expired: false,
          },
        ],
        holderCount: 5,
        publicly: null,
      },
    },
    {
      ...lager,
      id: "d",
      name: "Entwurf",
      publishedAt: null,
      management: UNUSED,
    },
  ]);
  render(await page());
  const [first, second] = screen.getAllByRole("listitem");
  expect(first!.textContent).toContain(
    "3 Seiten, Zugang: Miriam, Gruppe Lager, neu@example.test (eingeladen) und 2 weitere",
  );
  expect(first!.textContent).toContain(
    "Veröffentlicht: Gestern, 17:20. Der Entwurf ist neuer.",
  );
  expect(second!.textContent).toContain("Zugang: nur, wer die Base sieht");
  expect(second!.textContent).toContain("Noch nicht veröffentlicht");
  // The frame of an app shows only what is published.
  expect(screen.queryByRole("link", { name: "Entwurf" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Zugang zu Entwurf" }));
  expect(screen.getByText("Fenster für Entwurf")).toBeTruthy();
});

it("marks who manages the base a public app, and says when it rests", async () => {
  const management = {
    ...UNUSED,
    holders: [account("Miriam")],
    holderCount: 1,
  };
  listed([
    { ...lager, management: { ...management, publicly: "open" } },
    { ...lager, id: "r", management: { ...management, publicly: "resting" } },
  ]);
  render(await page());
  const [open, resting] = screen.getAllByRole("listitem");
  expect(open!.textContent).toContain("3 Seiten, Zugang: öffentlich");
  expect(resting!.textContent).toContain("Zugang: Miriam. Öffentlich ruht");
});

it("reaches the apps beyond the first ones, and starts over with a made up address", async () => {
  listed([lager], true);
  render(await page("erfunden"));
  expect(listBaseAppsWithUse).toHaveBeenLastCalledWith(
    { accountId: "a" },
    "b",
    { limit: 50, after: null },
  );
  const more = screen.getByRole("link", { name: "Weitere Apps" });
  const after = new URL(more.getAttribute("href")!, "http://x").searchParams;
  cleanup();
  listed([lager]);
  render(await page(after.get("nach")!));
  expect(listBaseAppsWithUse).toHaveBeenLastCalledWith(
    { accountId: "a" },
    "b",
    {
      limit: 50,
      after: { position: "2", id: "0197a000-0000-7000-8000-000000000001" },
    },
  );
  expect(screen.getByRole("link", { name: "Zum Anfang" })).toBeTruthy();
});

it("says the same to a reader of a base without apps and of one with drafts alone", async () => {
  listed([]);
  render(await page());
  expect(screen.getByRole("heading", { name: "Keine Apps" })).toBeTruthy();
  expect(screen.queryByRole("list")).toBeNull();
});

it("offers who manages the base to add an app and to edit one, not in an archived base", async () => {
  const managed = {
    ...lager,
    management: UNUSED,
  };
  Object.assign(rights, { canManage: true });
  listed([]);
  render(await page());
  expect(screen.getByRole("button", { name: "App" })).toBeTruthy();
  cleanup();
  listed([managed]);
  render(await page());
  expect(
    screen.getByRole("button", { name: `Aktionen für ${lager.name}` }),
  ).toBeTruthy();
  cleanup();
  rights.archived = true;
  render(await page());
  expect(screen.queryByRole("button", { name: "App" })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Aktionen/ })).toBeNull();
  Object.assign(rights, { canManage: false, archived: false });
});

it("adds an app with a page from a template that the table can fill", async () => {
  HTMLDialogElement.prototype.showModal ??= function () {
    this.open = true;
  };
  rights.canManage = true;
  listed([]);
  render(await page());
  rights.canManage = false;
  fireEvent.click(screen.getByRole("button", { name: "App" }));
  const radio = (name: RegExp) =>
    screen.getByRole<HTMLInputElement>("radio", { name });
  expect(radio(/^Liste mit Details/).checked).toBe(true);
  fireEvent.click(radio(/^Kanban/));
  const table = selectOf(screen.getByLabelText("Tabelle"));
  fireEvent.change(table, { target: { value: "k" } });
  expect(radio(/^Kanban.*In „Kunden“ fehlt ein Feld/).disabled).toBe(true);
  expect(radio(/^Liste mit Details/).checked).toBe(true);
  fireEvent.change(screen.getByLabelText("Name"), {
    target: { value: "Kundschaft" },
  });
  vi.mocked(createAppAction).mockResolvedValue({ status: "unknown_table" });
  fireEvent.click(screen.getByRole("button", { name: "Anlegen" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Diese Tabelle gibt es nicht mehr",
  );
  expect(createAppAction).toHaveBeenCalledWith({
    ...{ baseId: "b", name: "Kundschaft", template: "details", tableId: "k" },
  });
});

it("shows a name that is code as text", () => {
  const markup = renderToStaticMarkup(
    <AppList
      workspaceId="w"
      baseId="b"
      apps={[{ ...lager, name: "<img src=x>" }]}
      now={NOW}
    />,
  );
  expect(markup).not.toContain("<img");
});

it("leads on to an app, or to the list while it is not published", async () => {
  const open = () =>
    EntryPage({
      params: Promise.resolve({ id: "w", baseId: "b", appId: "l" }),
    });
  const found = (app: Partial<BaseApp> | null) =>
    vi.mocked(getBaseApp).mockResolvedValue(app as BaseApp | null);
  found({ id: "l", address: null, publishedAt: NOW });
  await expect(open()).rejects.toThrow("/a/l");
  found({ id: "l", address: "lager", publishedAt: NOW });
  await expect(open()).rejects.toThrow("/a/lager");
  found({ id: "l", publishedAt: null });
  await expect(open()).rejects.toThrow("/workspaces/w/bases/b/apps");
  found(null);
  await expect(open()).rejects.toThrow("404");
});
