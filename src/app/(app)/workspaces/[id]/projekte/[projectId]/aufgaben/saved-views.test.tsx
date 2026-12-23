// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { savedViewHref, type SavedViewItem } from "./saved-view";
import { SavedViews } from "./saved-views";
import {
  DEFAULT_VIEW,
  type ViewOptions,
  type ViewSource,
} from "./view-options";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("./saved-view-actions", () => ({ savedViewAction: vi.fn() }));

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
  href: savedViewHref("w", "p", {
    ...DEFAULT_VIEW,
    presentation: "board",
    view: id,
  }),
  ignored: [],
});

const show = (options: Partial<ViewOptions>) =>
  render(
    <SavedViews
      workspaceId="w"
      projectId="p"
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

  it("shows no row without a filter or a difference", () => {
    show({});
    expect(screen.queryByText(/weicht von/)).toBeNull();
    expect(screen.queryByRole("button", { name: /entfernen/ })).toBeNull();
  });

  it("is quiet while the open view shows what it stores", () => {
    show({ view: "ours", presentation: "board" });
    expect(screen.queryByText("Verwerfen")).toBeNull();
  });
});
