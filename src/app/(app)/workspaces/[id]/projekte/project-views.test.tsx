// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ProjectViews } from "./project-views";
import { DEFAULT_PROJECT_VIEW } from "./view-options";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.showPopover ??= () => {};
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

const show = (options: object) =>
  render(
    <ProjectViews
      path="/p"
      act={vi.fn()}
      source={{
        me: "me",
        statuses: [],
        peopleScope: { kind: "search_filter" },
        people: [],
        groups: [],
        fields: [],
      }}
      options={{ ...DEFAULT_PROJECT_VIEW, presentation: "table", ...options }}
      items={[]}
      unavailable={false}
      canShare
    />,
  );
const current = () =>
  screen
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

describe("the views of the project overview", () => {
  it("start with the two fixed ones, each open at its address", () => {
    show({});
    expect(current()).toEqual(["Alle Projekte(Tabelle)"]);
    expect(screen.queryByText("Verwerfen")).toBeNull();
    cleanup();
    show({ view: "stand", presentation: "board", sort: "zieltermin" });
    expect(current()).toEqual(["Nach Stand(Kanban)"]);
    expect(screen.queryByText("Verwerfen")).toBeNull();
  });

  it("keep a fixed view open while the display differs from it", () => {
    show({ view: "stand", presentation: "board", sort: "name" });
    expect(current()).toEqual(["Nach Stand(Kanban)"]);
    expect(screen.getByText("Verwerfen").getAttribute("href")).toBe(
      "/p?darstellung=kanban&sortierung=zieltermin&ansicht=stand",
    );
    expect(
      screen.getByRole("button", { name: "Als neue Ansicht speichern" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Speichern" })).toBeNull();
  });
});
