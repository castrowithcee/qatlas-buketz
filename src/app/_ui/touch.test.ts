// @vitest-environment happy-dom
import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axisOf, followTouch, takeTouch, type Gesture } from "./touch";

describe("the direction of a finger", () => {
  it.each([
    [6, 6, null],
    [7, 0, "across"],
    [-30, 20, "across"],
    // Slanted: scrolls.
    [28, 20, "along"],
    [20, 28, "along"],
    [0, -7, "along"],
  ])("%i across and %i along is %s", (dx, dy, axis) => {
    expect(axisOf(dx, dy)).toBe(axis);
  });
});

describe("followTouch", () => {
  let box: HTMLElement;
  let gesture: { [Name in keyof Gesture]: ReturnType<typeof vi.fn> };
  const begin = vi.fn();
  let stop: () => void;
  const at = (x: number, y = 0) => ({ clientX: x, clientY: y });
  const start = (...touches: object[]) =>
    fireEvent.touchStart(box.firstElementChild!, { touches });
  /** Whether the browser may go on with it. */
  const move = (...touches: object[]) =>
    fireEvent.touchMove(box.firstElementChild!, { touches });
  const lift = (...touches: object[]) =>
    fireEvent.touchEnd(box.firstElementChild!, { touches });

  beforeEach(() => {
    document.body.innerHTML = "<div><p>Text</p></div>";
    box = document.querySelector("div")!;
    gesture = { move: vi.fn(), end: vi.fn() };
    begin.mockReset().mockImplementation(() => gesture);
    stop = followTouch(box, begin);
  });
  afterEach(() => {
    stop();
    vi.restoreAllMocks();
  });

  it("asks once the direction is clear, and then keeps the browser from scrolling", () => {
    start(at(100));
    expect(move(at(104))).toBe(true);
    expect(begin).not.toHaveBeenCalled();
    expect(move(at(120))).toBe(false);
    expect(begin).toHaveBeenCalledWith(
      expect.objectContaining({ x: 100, axis: "across", dx: 20 }),
    );
    move(at(190, 3));
    expect(gesture.move).toHaveBeenLastCalledWith(
      expect.objectContaining({ dx: 90, dy: 3 }),
    );
    expect(lift()).toBe(false);
    expect(gesture.end).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ dx: 90 }),
    );
  });

  it("leaves a touch alone that is refused, whatever comes after", () => {
    begin.mockReturnValue(null);
    start(at(100));
    expect(move(at(120))).toBe(true);
    expect(move(at(200))).toBe(true);
    expect(lift()).toBe(true);
    expect(begin).toHaveBeenCalledOnce();
  });

  it.each([
    ["a second finger", () => start(at(100), at(10))],
    ["a second finger elsewhere", () => move(at(150), at(10))],
    ["the system", () => fireEvent.touchCancel(box.firstElementChild!)],
    ["the end of the view", () => stop()],
  ])("is broken off by %s", (_, breakOff) => {
    start(at(100));
    move(at(120));
    breakOff();
    expect(gesture.end).toHaveBeenCalledExactlyOnceWith(null);
    expect(move(at(200))).toBe(true);
  });

  it("ends without effect when what was touched is taken away", () => {
    start(at(100));
    move(at(120));
    const target = box.firstElementChild!;
    target.remove();
    fireEvent.touchEnd(target, { touches: [] });
    expect(gesture.end).toHaveBeenCalledExactlyOnceWith(null);
  });

  it("leaves selected text to the browser", () => {
    vi.spyOn(document, "getSelection").mockReturnValue({
      isCollapsed: false,
    } as Selection);
    start(at(100));
    expect(move(at(120))).toBe(true);
    expect(begin).not.toHaveBeenCalled();
  });

  it("gives way to an entry that is held, until the next touch", () => {
    start(at(100));
    expect(takeTouch()).toBe(true);
    expect(move(at(120))).toBe(true);
    lift();
    start(at(100));
    expect(move(at(120))).toBe(false);
    expect(takeTouch()).toBe(false);
  });
});
