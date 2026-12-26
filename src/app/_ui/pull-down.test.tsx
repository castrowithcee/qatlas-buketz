// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ItemSheet } from "./item-view";
import { closesBy } from "./pull-down";
import { RescuedTextSheet } from "./rescued-text";
import { Sheet } from "./sheet";

const dismissText = vi.hoisted(() => vi.fn());
vi.mock("./open-pages", () => ({
  dismissText,
  useRescuedText: () => ({ text: "Mein Text", reason: "gone", isTask: false }),
}));

const onClose = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  onClose.mockReset();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(width < 40rem)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // happy-dom lays nothing out: as if it were still shown.
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("closes after a long way or a quick one", () => {
  expect(closesBy({ dy: 89, vy: 0 })).toBe(false);
  expect(closesBy({ dy: 90, vy: 0 })).toBe(true);
  expect(closesBy({ dy: 24, vy: 0.6 })).toBe(true);
  expect(closesBy({ dy: 23, vy: 2 })).toBe(false);
});

const show = () =>
  render(
    <Sheet title="Blatt" onClose={onClose}>
      <p>Text</p>
      <input aria-label="Name" />
    </Sheet>,
  );
const dialog = () => screen.getByRole("dialog");
const touch = (clientY: number, clientX = 100) => ({ clientX, clientY });
function pull(by: number, on: Element = screen.getByText("Text")) {
  fireEvent.touchStart(on, { touches: [touch(100)] });
  fireEvent.touchMove(on, { touches: [touch(110)] });
  fireEvent.touchMove(on, { touches: [touch(100 + by)] });
}
const lift = (on: Element = screen.getByText("Text")) =>
  fireEvent.touchEnd(on, { touches: [] });

describe("a sheet pulled down", () => {
  it("closes like its button, and comes back when it stays open", () => {
    show();
    pull(100);
    expect(dialog().style.transform).toBe("translateY(100px)");
    expect(onClose).not.toHaveBeenCalled();
    lift();
    act(() => vi.advanceTimersByTime(200));
    expect(onClose).toHaveBeenCalledOnce();
    act(() => vi.runAllTimers());
    expect(dialog().style.transform).toBe("");
  });

  it("comes back when it is broken off", () => {
    show();
    pull(100);
    fireEvent.touchStart(screen.getByText("Text"), {
      touches: [touch(200), touch(10)],
    });
    act(() => vi.runAllTimers());
    expect(onClose).not.toHaveBeenCalled();
    expect(dialog().style.transform).toBe("");
  });

  it("scrolls what is not at its top", () => {
    show();
    const text = screen.getByText("Text");
    text.parentElement!.scrollTop = 40;
    pull(100);
    expect(dialog().style.transform).toBe("");
  });

  it("leaves fields and a sheet over the whole page alone", () => {
    show();
    pull(100, screen.getByLabelText("Name"));
    expect(dialog().style.transform).toBe("");
    cleanup();
    render(
      <ItemSheet title="Aufgabe" head={null} onClose={onClose}>
        <p>Text</p>
      </ItemSheet>,
    );
    pull(100);
    expect(dialog().style.transform).toBe("");
  });

  it("asks about text that is not stored, as its button does", () => {
    render(<RescuedTextSheet />);
    pull(100, screen.getByText(/^Du siehst diese Seite nicht mehr/));
    lift(screen.getByText(/^Du siehst diese Seite nicht mehr/));
    act(() => vi.runAllTimers());
    expect(dismissText).not.toHaveBeenCalled();
    expect(screen.getByText(/^Kopiere den Text, wenn/)).toBeDefined();
    expect(dialog().style.transform).toBe("");
  });
});
