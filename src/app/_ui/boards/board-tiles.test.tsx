// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { BoardTiles } from "./board-tiles";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("../board-actions", () => ({}));
vi.mock("../guest-link-actions", () => ({}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(cleanup);

it("shows each board with its picture and leads to it in its place", () => {
  render(
    <BoardTiles
      workspaceId="w"
      place={{ kind: "teamspace", id: "t" }}
      canEdit
      boards={[
        {
          id: "b",
          name: "Shopweg",
          version: 2,
          revision: 7,
          symbol: null,
          canShare: false,
          lastChange: {
            on: "2026-03-01",
            at: null,
            by: null,
          },
        },
      ]}
    />,
  );
  expect(
    screen.getByRole("link", { name: "Shopweg" }).getAttribute("href"),
  ).toBe("/workspaces/w/wissen/t/boards/b");
  expect(document.querySelector("img")!.getAttribute("src")).toBe(
    "/api/v1/boards/b/svg?v=7-2",
  );
  screen.getByRole("button", { name: "Aktionen für Shopweg" });
});
