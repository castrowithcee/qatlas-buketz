// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EdgeBack } from "./edge-back";

const back = vi.fn();
beforeEach(() => {
  back.mockReset();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(width < 48rem)",
  }));
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([
    new DOMRect(),
  ] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const show = (more?: ReactNode) =>
  render(
    <>
      <button type="button" data-edge-back onClick={back}>
        Zurück
      </button>
      <p>Text</p>
      {more}
      <EdgeBack />
    </>,
  );
function swipe(from: number, by: number, on = screen.getByText("Text")) {
  const touches = (clientX: number) => ({
    touches: [{ clientX, clientY: 300 }],
  });
  fireEvent.touchStart(on, touches(from));
  fireEvent.touchMove(on, touches(from + 10));
  fireEvent.touchMove(on, touches(from + by));
}
const lift = (on = screen.getByText("Text")) =>
  fireEvent.touchEnd(on, { touches: [] });
const arrow = () => document.querySelector("[data-edge-arrow]");

it("uses the way back of the page, shown by an arrow", () => {
  show();
  swipe(20, 72);
  expect(arrow()!.hasAttribute("data-ready")).toBe(true);
  expect(back).not.toHaveBeenCalled();
  lift();
  expect(back).toHaveBeenCalledOnce();
  expect(arrow()).toBeNull();
});

it("does nothing before the threshold, further in and in the strip of the system", () => {
  show();
  swipe(30, 71);
  lift();
  for (const from of [19, 56]) {
    swipe(from, 200);
    expect(arrow()).toBeNull();
    lift();
  }
  expect(back).not.toHaveBeenCalled();
});

it("leaves areas with an own movement, sheets and what is scrolled aside alone", () => {
  show(
    <>
      <div data-no-edge-back>Fläche</div>
      <dialog open>Blatt</dialog>
      <div style={{ overflowX: "auto" }}>Breit</div>
    </>,
  );
  const wide = screen.getByText("Breit");
  Object.defineProperty(wide, "scrollWidth", { value: 900 });
  wide.scrollLeft = 10;
  for (const name of ["Fläche", "Blatt", "Breit"]) {
    swipe(30, 200, screen.getByText(name));
    lift(screen.getByText(name));
  }
  expect(back).not.toHaveBeenCalled();
  wide.scrollLeft = 0;
  swipe(30, 200, wide);
  lift(wide);
  expect(back).toHaveBeenCalledOnce();
});

it("uses the way back within an app on a page only there", () => {
  const within = vi.fn();
  show(
    <div data-live-app="">
      <button type="button" data-edge-back onClick={within}>
        Alle Weine
      </button>
      <p>Eintrag</p>
    </div>,
  );
  swipe(30, 200);
  lift();
  expect(back).toHaveBeenCalledOnce();
  expect(within).not.toHaveBeenCalled();
  swipe(30, 200, screen.getByText("Eintrag"));
  lift(screen.getByText("Eintrag"));
  expect(within).toHaveBeenCalledOnce();
  expect(back).toHaveBeenCalledOnce();
});
