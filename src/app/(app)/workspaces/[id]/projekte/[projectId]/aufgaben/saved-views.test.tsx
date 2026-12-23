// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { savedViewHref, type SavedViewItem } from "./saved-view";
import { SavedViews } from "./saved-views";
import { DEFAULT_VIEW, type ViewOptions } from "./view-options";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("./saved-view-actions", () => ({ savedViewAction: vi.fn() }));

afterEach(cleanup);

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

  it("is quiet while the open view shows what it stores", () => {
    show({ view: "ours", presentation: "board" });
    expect(screen.queryByText("Verwerfen")).toBeNull();
  });
});
