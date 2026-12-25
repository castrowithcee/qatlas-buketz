// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openPublicApp, type PublicApp } from "@/lib/apps";
import PublicAppLayout from "./[adresse]/layout";
import NoPublicPage from "./[adresse]/not-found";
import { leadToPublicAddress } from "./[adresse]/opened";
import { publicAppMetadata, PublicAppScreen } from "./[adresse]/public-screen";

const at = vi.hoisted(() => ({ pageId: null as string | null }));
vi.mock("@/lib/apps", () => ({ openPublicApp: vi.fn() }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("404");
  },
  redirect: (to: string) => {
    throw new Error(to);
  },
  usePathname: () => "/a/lager",
  useRouter: () => ({ refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
  useSelectedLayoutSegment: () => at.pageId,
}));

const pageOf = (id: string, name: string, text: string) => ({
  ...{ id, name, kind: "free" as const },
  blocks: [
    { ...{ id: `${id}b`, x: 0, y: 0, w: 12, h: 1 }, type: "text" as const },
  ].map((block) => ({ ...block, text })),
});
const app: PublicApp = {
  ...{ id: "1", address: "lager", name: "Lager", icon: null, color: null },
  ...{ timeZone: "Europe/Berlin", fields: {} },
  pages: [pageOf("p", "Heute", "Willkommen"), pageOf("q", "Weine", "Alle")],
};
const adresse = "lager";
const show = async (pageId?: string) => {
  at.pageId = pageId ?? null;
  const children = await PublicAppScreen({ adresse, pageId });
  const params = Promise.resolve({ adresse });
  render(await PublicAppLayout({ params, children }));
};

beforeEach(() => {
  vi.mocked(openPublicApp).mockResolvedValue(app);
});
afterEach(cleanup);

it("shows a page with the way to the others and to the sign-in", async () => {
  await show("q");
  expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Weine");
  expect(screen.getByText("Alle")).toBeTruthy();
  const pages = within(
    screen.getByRole("navigation", { name: "Seiten der App" }),
  );
  const [first, second] = pages.getAllByRole("link");
  expect(first!.getAttribute("href")).toBe("/a/lager/p");
  expect(first!.hasAttribute("aria-current")).toBe(false);
  expect(second!.getAttribute("aria-current")).toBe("page");
  expect(
    screen.getByRole("link", { name: "Anmelden" }).getAttribute("href"),
  ).toBe("?anmelden");
  expect(screen.queryByRole("link", { name: "App verlassen" })).toBeNull();
  expect(screen.getByRole("link", { name: /Lizenzen/ })).toBeTruthy();
  expect((await publicAppMetadata({ adresse })).title).toBe("Heute – Lager");
});

it("says so when there is no page for everybody", async () => {
  vi.mocked(openPublicApp).mockResolvedValue({ ...app, pages: [] });
  await show();
  expect(
    screen.getByText("Diese App zeigt ohne Konto noch nichts."),
  ).toBeTruthy();
  expect(screen.queryByRole("navigation")).toBeNull();
});

it("leads to the address that counts now, and to the sign-in once it has ended", async () => {
  const search = Promise.resolve({ eintrag: "e&x", mehr: "nein" });
  await leadToPublicAddress({ adresse }, search);
  await expect(
    leadToPublicAddress({ adresse: "frueher", pageId: "q" }, search),
  ).rejects.toThrow("/a/lager/q?eintrag=e%26x");
  vi.mocked(openPublicApp).mockResolvedValue(null);
  await expect(PublicAppScreen({ adresse })).rejects.toThrow("/a/lager");
});

it("answers the same for a page that is not for everybody and one that never was", async () => {
  await expect(PublicAppScreen({ adresse, pageId: "x" })).rejects.toThrow(
    "404",
  );
  render(<NoPublicPage />);
  expect(
    screen.getByRole("heading", { name: "Diese Seite ist nicht verfügbar" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "Anmelden" })).toBeTruthy();
});

describe("a link to change what was sent", () => {
  const form = (id: string) => ({
    ...{ id, x: 0, y: 0, w: 12, h: 1, type: "form" as const },
    fields: [{ fieldId: "n", name: "Name", type: "text" as const }],
  });
  const fetched = vi.fn<typeof fetch>();
  beforeEach(() => {
    const [page] = app.pages;
    vi.mocked(openPublicApp).mockResolvedValue({
      ...{ ...app, pages: [{ ...page!, blocks: [form("f"), form("g")] }] },
    });
    vi.stubGlobal("fetch", fetched.mockReset());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });
  const arrive = async (hash: string) => {
    window.history.replaceState(null, "", `/a/lager/p?x=1${hash}`);
    await show("p");
  };

  it("opens the form that it belongs to, and is gone from the address", async () => {
    fetched.mockResolvedValue(
      Response.json({
        ...{ values: { n: "Clara" }, state: "s", closed: false },
        until: "2026-05-15T10:00:00.000Z",
      }),
    );
    await arrive("#angaben=g.geheim");
    await screen.findByRole("button", { name: "Änderungen speichern" });
    expect(window.location.href).toMatch(/\/a\/lager\/p\?x=1$/);
    const [[path, init]] = fetched.mock.calls as [[string, RequestInit]];
    expect(path).toBe("/app-daten/1/pages/p/blocks/g/own-entry");
    expect(init.body).toBe('{"secret":"geheim"}');
    const [other, own] = screen.getAllByRole<HTMLTextAreaElement>("textbox", {
      name: "Name",
    });
    expect([other!.value, own!.value]).toEqual(["", "Clara"]);
  });

  it("says so when its form is not there any more", async () => {
    await arrive("#angaben=x.geheim");
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Dieser Link gilt nicht oder nicht mehr",
    );
    expect(window.location.hash).toBe("");
    expect(fetched).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "Absenden" })).toHaveLength(2);
  });
});
