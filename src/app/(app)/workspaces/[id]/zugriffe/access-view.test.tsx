// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccessLink, AccessPerson, AccessTotals } from "@/lib/access";
import { AccessOverview, type ListData } from "./access-view";
import { NO_ACCESS } from "./view";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("./actions", () => ({
  loadAccessAction: vi.fn(),
  placeAccessAction: vi.fn(),
  personAccessAction: vi.fn(async () => ({ items: [], next: null })),
}));

afterEach(cleanup);

const totals: AccessTotals = {
  people: 1,
  places: 2,
  hiddenPlaces: 3,
  externals: 1,
  invitations: 1,
  links: 1,
};
const show = (list: ListData, hidesPlaces = true) =>
  render(
    <AccessOverview
      workspaceId="w"
      search=""
      person=""
      timeZone="Europe/Berlin"
      publicUrl="https://qatlas-one.example/"
      totals={totals}
      list={list}
      hidesPlaces={hidesPlaces}
      endsPublicLinks={false}
    />,
  );

const guest: AccessPerson = {
  kind: "account",
  id: "p",
  name: "Nadja",
  email: null,
  role: "Gast",
  external: true,
  agent: false,
  locked: false,
  groups: [],
  placeCount: 0,
  appCount: 0,
  pageCount: 0,
};

const link = (name: string, path: string | null): AccessLink => ({
  id: name,
  kind: "page",
  targetId: name,
  name,
  place: { kind: "teamspace", id: "t", name: "Vertrieb" },
  pageCount: null,
  createdOn: "2026-03-02",
  expiresAt: null,
  mayDraw: null,
  path,
});

describe("AccessOverview", () => {
  it("counts hidden places only in the view of the places", () => {
    show({ view: "orte", items: [], next: null });
    expect(screen.getByText("3 weitere Orte: Keine Berechtigung")).toBeTruthy();
    expect(screen.queryByText(/fehlen hier/)).toBeNull();
  });

  it("says of a guest without access nothing but that", async () => {
    show({ view: "externe", items: [guest], next: null });
    fireEvent.click(screen.getByRole("button", { name: /Nadja/ }));
    const text = await screen.findByText(NO_ACCESS);
    expect(text.parentElement!.textContent).toBe(NO_ACCESS);
    // Once for the whole answer, without a number.
    expect(screen.getAllByText(/fehlen hier/)).toHaveLength(1);
  });

  it("gives a link without address only target and time", () => {
    show({
      view: "links",
      items: [link("Offen", "/s/abc"), link("Zu", null)],
      next: null,
    });
    expect(screen.getByText("https://qatlas-one.example/s/abc")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: /Ansehen/ })).toHaveLength(1);
    const closed = screen.getByText("Zu").closest("li")!;
    expect(closed.textContent).toBe("ZuSeite in Vertrieb, seit 02.03.2026");
  });
});
