// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dropZone } from "../drag";
import { offerUndo, UndoHost } from "../undo";
import { BoardTable } from "./area/board-table";
import { BoardTiles } from "./board-tiles";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
vi.mock("../board-actions", () => ({}));
vi.mock("../guest-link-actions", () => ({}));
const embedding = vi.hoisted(() => ({
  embedAction: vi.fn(),
  takeBackAction: vi.fn(),
  findPagesAction: vi.fn(),
}));
vi.mock("../embed/actions", () => embedding);

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  offerUndo(null);
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

const board = {
  id: "b",
  name: "Shopweg",
  version: 2,
  revision: 7,
  symbol: null,
  canShare: false,
  seesHistory: false,
  lastChange: { on: "2026-03-01", at: null, by: null },
};
const place = { kind: "teamspace" as const, id: "t" };
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

it("shows each board with its picture and leads to it in its place", () => {
  render(<BoardTiles workspaceId="w" place={place} canEdit boards={[board]} />);
  expect(
    screen.getByRole("link", { name: "Shopweg" }).getAttribute("href"),
  ).toBe("/workspaces/w/wissen/t/boards/b");
  expect(document.querySelector("img")!.getAttribute("src")).toBe(
    "/api/v1/boards/b/svg?v=7-2",
  );
  screen.getByRole("button", { name: "Aktionen für Shopweg" });
});

describe("showing a board on a page", () => {
  const lists = {
    tiles: (
      <BoardTiles
        workspaceId="w"
        place={place}
        canEdit={false}
        boards={[board]}
      />
    ),
    table: (
      <BoardTable
        workspaceId="w"
        boards={[
          {
            ...board,
            placeId: "t",
            place: { ...place, name: "Handbuch" },
            canEdit: false,
          },
        ]}
      />
    ),
  };

  it.each(Object.entries(lists))(
    "is done by dragging it from the %s, also for a reader",
    async (_, list) => {
      embedding.embedAction.mockResolvedValue({
        status: "embedded",
        name: "Shopweg",
        page: "Urlaub",
        blocks: ["x"],
        reach: "personal",
      });
      render(
        <>
          <p {...dropZone({ kind: "page", id: "s", name: "Urlaub" })}>Urlaub</p>
          <p {...dropZone({ ...place, name: "Handbuch" })}>Handbuch</p>
          {list}
          <UndoHost />
        </>,
      );
      const label = () => document.querySelector("[data-drag-label]");
      const over = vi.spyOn(document, "elementFromPoint");
      const pointer = { pointerId: 1, button: 0, clientX: 10 };
      over.mockReturnValue(screen.getByText("Handbuch", { selector: "p" }));
      const link = screen.getByRole("link", { name: /Shopweg/ });
      fireEvent.pointerDown(link, { ...pointer, clientY: 0 });
      fireEvent.pointerMove(window, { ...pointer, clientY: 90 });
      expect(label()).toBeNull();
      over.mockReturnValue(screen.getByText("Urlaub"));
      fireEvent.pointerMove(window, { ...pointer, clientY: 95 });
      expect(label()!.textContent).toBe("In „Urlaub“ einbetten");
      fireEvent.pointerUp(window, { ...pointer, clientY: 95 });
      await settle();
      expect(embedding.embedAction).toHaveBeenCalledExactlyOnceWith("s", {
        kind: "board",
        id: "b",
      });
      screen.getByText(
        "„Shopweg“ in „Urlaub“ eingebettet. Das Board ist persönlich. Andere, die diese Seite sehen, sehen es nicht.",
      );
    },
  );

  it("is offered in its menu with a choice of pages", async () => {
    HTMLDialogElement.prototype.showModal ??= function (
      this: HTMLDialogElement,
    ) {
      this.open = true;
    };
    embedding.findPagesAction.mockResolvedValue([
      { kind: "page", id: "s", title: "Urlaub", symbol: null, place: "Team" },
    ]);
    embedding.embedAction.mockResolvedValueOnce({
      status: "refused",
      message: "Geht nicht.",
    });
    render(lists.tiles);
    const menu = screen.getByRole("button", { name: "Aktionen für Shopweg" });
    expect(menu.closest("[data-drag-menu]")).toBeTruthy();
    fireEvent.click(menu);
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "In Seite einbetten",
        hidden: true,
      }),
    );
    screen.getByRole("dialog", { name: "„Shopweg“ in Seite einbetten" });
    await settle();
    expect(embedding.findPagesAction).toHaveBeenCalledWith("w", "");
    fireEvent.click(screen.getByRole("button", { name: /Urlaub/ }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Geht nicht.");
    embedding.embedAction.mockResolvedValue({
      status: "embedded",
      name: "Shopweg",
      page: "Urlaub",
      blocks: ["x"],
      reach: "all",
    });
    fireEvent.click(screen.getByRole("button", { name: /Urlaub/ }));
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(embedding.embedAction).toHaveBeenLastCalledWith("s", {
      kind: "board",
      id: "b",
    });
  });
});
