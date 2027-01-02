// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SavedViewItem } from "@/app/_ui/saved-view";
import { SavedViews } from "./saved-views";
import {
  DEFAULT_VIEW,
  savedViewHref,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace, refresh: vi.fn() }),
}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const source: ViewSource = {
  me: "me",
  statuses: [],
  types: [],
  labels: [],
  sections: [],
  peopleScope: { kind: "search_filter" },
  people: [],
  fields: [],
};

const item = (id: string, canChange: boolean): SavedViewItem => ({
  id,
  name: id,
  shared: canChange,
  canChange,
  version: 1,
  presentation: "board",
  href: savedViewHref("/workspaces/w/projekte/p", {
    ...DEFAULT_VIEW,
    presentation: "board",
    view: id,
  }),
  ignored: [],
});

const show = (options: Partial<ViewOptions>, carried?: string) =>
  render(
    <SavedViews
      carried={carried}
      path="/workspaces/w/projekte/p"
      act={vi.fn()}
      source={source}
      options={{ ...DEFAULT_VIEW, presentation: "list", ...options }}
      items={[item("mine", false), item("ours", true)]}
      unavailable={false}
      canShare={false}
    />,
  );
const link = (name: RegExp) => screen.getByRole("link", { name });
const button = (name: string) => screen.queryByRole("button", { name });

describe("the bar of views", () => {
  it("starts with all tasks at the plain address and marks it", () => {
    show({});
    expect(link(/^Alle Aufgaben/).getAttribute("href")).toBe(
      "/workspaces/w/projekte/p",
    );
    expect(link(/^Alle Aufgaben/).getAttribute("aria-current")).toBe("page");
    expect(link(/^mine \(Kanban, nur für dich\)/)).toBeTruthy();
    expect(screen.queryByText("Verwerfen")).toBeNull();
    expect(button("Ansicht „mine“ bearbeiten")).toBeNull();
    expect(button("Ansicht „ours“ bearbeiten")).toBeTruthy();
  });

  it("offers to keep a different display of all tasks as a new view", () => {
    show({ presentation: "table" });
    expect(screen.getByText("Verwerfen")).toBeTruthy();
    expect(button("Als neue Ansicht speichern")).toBeTruthy();
    expect(button("Speichern")).toBeNull();
  });

  it("offers saving only to who may change the open view", () => {
    show({ view: "ours", presentation: "list" });
    expect(button("Speichern")).toBeTruthy();
    cleanup();
    show({ view: "mine", presentation: "list" });
    expect(button("Speichern")).toBeNull();
    expect(button("Als eigene Ansicht speichern")).toBeTruthy();
  });

  it("begins a new view over several projects with the categories, as long as nothing was changed", async () => {
    const act_ = vi.fn().mockResolvedValue({ ok: true, message: "" });
    const add = async (options: Partial<ViewOptions>) => {
      cleanup();
      render(
        <SavedViews
          path="/workspaces/w/aufgaben"
          act={act_}
          source={{ ...source, acrossProjects: true }}
          options={{ ...DEFAULT_VIEW, presentation: "list", ...options }}
          items={[]}
          unavailable={false}
          canShare={false}
        />,
      );
      fireEvent.click(screen.getByRole("button", { name: "Neue Ansicht" }));
      await act(async () =>
        fireEvent.click(screen.getByRole("menuitem", { name: "Liste" })),
      );
      return act_.mock.lastCall![0].query;
    };
    expect(await add({})).toContain("gruppe=kategorie");
    expect(await add({ group: "projekt" })).toContain("gruppe=projekt");
  });

  it("shows no row without a filter or a difference", () => {
    show({});
    expect(screen.queryByText(/weicht von/)).toBeNull();
    expect(screen.queryByRole("button", { name: /entfernen/ })).toBeNull();
  });

  it("keeps the shown month beside a choice, but not as a change of the view", async () => {
    const month = "monat=2027-02";
    const choose = (name: string) =>
      act(async () => {
        fireEvent.click(
          screen.getAllByRole("menuitemradio", { name, hidden: true })[0]!,
        );
      });
    show({ view: "ours", presentation: "board" }, month);
    expect(screen.queryByText("Verwerfen")).toBeNull();
    await choose("Absteigend");
    expect(replace).toHaveBeenLastCalledWith(
      "/workspaces/w/projekte/p?darstellung=kanban&richtung=ab&ansicht=ours&monat=2027-02",
      { scroll: false },
    );
    // Another presentation shows no month.
    await choose("Tabelle");
    expect(replace.mock.lastCall![0]).not.toContain("monat");
  });

  it("offers a calendar, whose days take the place of groups", () => {
    show({ presentation: "calendar" });
    expect(
      screen.getAllByRole("menuitem", { name: "Kalender", hidden: true }),
    ).toHaveLength(1);
    expect(screen.queryByText("Gruppieren nach")).toBeNull();
    expect(screen.getAllByText("Sortieren nach").length).toBeGreaterThan(0);
  });

  it("is quiet while the open view shows what it stores", () => {
    show({ view: "ours", presentation: "board" });
    expect(screen.queryByText("Verwerfen")).toBeNull();
  });
});
