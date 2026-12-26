// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { COPY_ONLY } from "../copy-instead";
import { BoardMenu } from "./board-menu";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/",
}));
const actions = vi.hoisted(() => ({
  boardTargetsAction: vi.fn(),
  duplicateBoardAction: vi.fn(),
  moveBoardAction: vi.fn(),
  previewBoardMoveAction: vi.fn(),
}));
vi.mock("../board-actions", () => actions);
vi.mock("../guest-link-actions", () => ({}));
vi.mock("../embed/actions", () => ({}));

// happy-dom has no popover API.
beforeAll(() => {
  HTMLElement.prototype.hidePopover ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const settle = () => act(() => new Promise((done) => setTimeout(done, 20)));

it("copies a board to a place it may not be moved to, and says why", async () => {
  const mine = { kind: "personal", id: "m" };
  actions.boardTargetsAction.mockResolvedValue({
    status: "ok",
    places: [{ ...mine, name: "Mein Bereich" }],
  });
  actions.previewBoardMoveAction.mockResolvedValue({
    status: "copy",
    newReaders: [{ id: "l", name: "Leonie", roleName: "Leser" }],
  });
  actions.duplicateBoardAction.mockResolvedValue({
    status: "created",
    id: "n",
  });
  const tell = vi.fn();
  render(
    <BoardMenu
      workspaceId="w"
      place={{ kind: "teamspace", id: "t" }}
      board={{ id: "b", name: "Shopweg", version: 2 }}
      canEdit
      canShare={false}
      onRename={() => {}}
      tell={tell}
    />,
  );
  const submit = async (name: string) => {
    const button = within(screen.getByRole("dialog")).getByRole("button", {
      name,
    });
    fireEvent.submit(button.closest("dialog")!.querySelector("form")!);
    await settle();
  };
  fireEvent.click(screen.getByRole("button", { name: "Aktionen für Shopweg" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Verschieben" }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: /^Neuer Ort:/ }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Mein Bereich" }));
  await submit("Weiter");
  const sheet = screen.getByRole("dialog", { name: "„Shopweg“ kopieren" });
  expect(sheet.textContent).toContain(COPY_ONLY);
  expect(sheet.textContent).toContain("Leonie (Leser)");
  await submit("Kopieren");
  expect(actions.duplicateBoardAction).toHaveBeenCalledExactlyOnceWith(
    "b",
    mine,
  );
  expect(actions.moveBoardAction).not.toHaveBeenCalled();
  expect(tell).toHaveBeenCalledExactlyOnceWith(
    "info",
    "„Shopweg“ ist nach „Mein Bereich“ kopiert.",
  );
  expect(screen.queryByRole("dialog")).toBeNull();
});
