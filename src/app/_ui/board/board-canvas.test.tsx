// @vitest-environment happy-dom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BoardDocument } from "@/lib/boards/format/document";
import type { Patch } from "@/lib/boards/format/element";
import { add, shape } from "@/lib/boards/format/test-board";
import { BoardCanvas, MANY_ELEMENTS } from "./board-canvas";
import type { BoardEditor, BoardSurfaceProps } from "./board-editor";
import type { OpenBoard } from "./open-board";

const router = { push: vi.fn(), refresh: vi.fn() };
vi.mock("next/navigation", () => ({ useRouter: () => router }));

let surface: BoardSurfaceProps;
let isThere = false;
const edits: Patch[] = [];
const editor = {
  onEdit: () => () => {},
  onFree: () => () => {},
  onLook: vi.fn(() => () => {}),
  onMove: () => () => {},
  takeEdits: () => (isThere ? edits.splice(0) : []),
  show: vi.fn(),
  showAll: vi.fn(),
  fit: vi.fn(),
  showLook: vi.fn(),
  showFigures: vi.fn(),
  needsEscape: vi.fn(() => false),
} satisfies BoardEditor;
vi.mock("./load-surface", async () => {
  const { useEffect, useLayoutEffect } = await import("react");
  function Surface(props: BoardSurfaceProps) {
    const { onReady } = props;
    useEffect(() => {
      surface = props;
    });
    useEffect(() => onReady(editor), [onReady]);
    useLayoutEffect(() => {
      isThere = true;
      return () => void (isThere = false);
    }, []);
    return <div data-testid="surface" />;
  }
  return { loadSurface: async () => Surface };
});

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

const look = { background: "#ffffff", gridSize: null, gridEnabled: false };
function board(change: Partial<OpenBoard> = {}): OpenBoard {
  return {
    document: BoardDocument.create([shape("a", "a0")]),
    presence: null,
    canEdit: true,
    save: "confirmed",
    isOffline: false,
    end: null,
    loss: null,
    store: {
      edit: vi.fn(),
      onCollect: () => () => {},
      retry: vi.fn(),
      dismissLoss: vi.fn(),
    } as unknown as OpenBoard["store"],
    ...change,
  };
}
const canvas = (open: OpenBoard) => (
  <BoardCanvas
    board={open}
    name="Shopweg"
    look={look}
    target={null}
    onLook={() => {}}
  />
);
async function show(open: OpenBoard) {
  const view = render(canvas(open));
  await screen.findByTestId("surface");
  await act(async () => {});
  return {
    ...view,
    update: (next: OpenBoard) => act(async () => view.rerender(canvas(next))),
  };
}
const says = (text: string | RegExp) => screen.queryByText(text);

it("draws the board and moves to it once", async () => {
  const open = board();
  const { update } = await show(open);
  expect(screen.getByRole("region").getAttribute("aria-label")).toBe(
    "Zeichenfläche Shopweg",
  );
  expect(editor.showAll).toHaveBeenCalledOnce();
  expect(editor.fit).toHaveBeenCalledOnce();
  expect(editor.showLook).toHaveBeenCalledWith(look);
  expect(surface).toMatchObject({ isWritable: true, colorScheme: "light" });
  // The board comes in another document.
  await update({ ...open, document: BoardDocument.create() });
  expect(editor.showAll).toHaveBeenCalledTimes(2);
  expect(editor.fit).toHaveBeenCalledOnce();
  expect(says("Leere Fläche")).not.toBeNull();
});

it("hands over the last change when it is closed", async () => {
  const open = board();
  const { unmount } = await show(open);
  edits.push({ id: "a", set: { x: 4 } });
  unmount();
  expect(open.store.edit).toHaveBeenCalledWith([{ id: "a", set: { x: 4 } }]);
});

it("turns to reading and says what was lost", async () => {
  const open = board();
  const { update } = await show(open);
  await update({ ...open, canEdit: false, loss: "read_only" });
  expect(surface.isWritable).toBe(false);
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(says(/nur noch ansehen/)).not.toBeNull();
  screen.getByRole("button", { name: "Schließen" }).click();
  expect(open.store.dismissLoss).toHaveBeenCalledOnce();
});

it("tells the page that the board is gone, and shows nothing of it", async () => {
  const open = board();
  const { update } = await show(open);
  await update({ ...open, document: null, canEdit: false, end: "gone" });
  expect(router.refresh).toHaveBeenCalledOnce();
  expect(screen.queryByTestId("surface")).toBeNull();
  expect(says(/gibt es nicht mehr/)).not.toBeNull();
});

it("goes on without a connection", async () => {
  await show(board({ isOffline: true, save: "local" }));
  expect(says(/Du kannst weiterzeichnen/)).not.toBeNull();
  expect(surface.isWritable).toBe(true);
});

it("warns of a large board until it was read", async () => {
  const elements = Array.from({ length: MANY_ELEMENTS }, (_, n) =>
    shape(`e${n}`, "a0"),
  );
  const { document } = board();
  await show(board({ document }));
  expect(says(/höchstens 10\.000/)).toBeNull();
  await act(async () => void document!.edit(elements.map(add)));
  expect(says(/5\.001 von höchstens 10\.000/)).not.toBeNull();
  await act(async () =>
    screen.getByRole("button", { name: "Schließen" }).click(),
  );
  expect(says(/höchstens 10\.000/)).toBeNull();
});

it("keeps a guest out of the app", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  opened.mockClear();
  const images = { resolve: async () => null };
  const canvas = (open: OpenBoard) => (
    <BoardCanvas
      board={open}
      name="Shopweg"
      look={look}
      target={null}
      guest={{ images }}
    />
  );
  const open = board({ isOffline: true });
  const view = render(canvas(open));
  await screen.findByTestId("surface");
  await act(async () => {});
  expect(surface).toMatchObject({ images, canSetLook: false });
  expect(says(/Lass das Fenster offen/)).not.toBeNull();
  expect(says(/auf diesem Gerät/)).toBeNull();
  for (const link of ["/suche", `${location.origin}/workspaces/w`]) {
    expect(surface.hidesLink!(link)).toBe(true);
    surface.onOpenLink(link);
  }
  expect(opened).not.toHaveBeenCalled();
  surface.onOpenLink("https://example.org/x");
  expect(opened.mock.calls[0]!.slice(1)).toEqual([
    "_blank",
    "noopener,noreferrer",
  ]);
  const less = { ...open, canEdit: false };
  await act(async () => view.rerender(canvas(less)));
  expect(router.push).not.toHaveBeenCalled();
  expect(router.refresh).not.toHaveBeenCalled();
});

it("opens a link in the app or in a window of its own", async () => {
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  await show(board());
  surface.onOpenLink("/suche?q=1#a");
  expect(router.push).toHaveBeenCalledWith("/suche?q=1#a");
  surface.onOpenLink("https://example.org/x");
  expect(String(opened.mock.calls[0]![0])).toBe("https://example.org/x");
  expect(opened.mock.calls[0]!.slice(1)).toEqual([
    "_blank",
    "noopener,noreferrer",
  ]);
});
