// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppBlock } from "@/lib/apps/format";
import { createBlockDrag, type Moving } from "./drag-block";
import { note } from "./test-draft";

// Columns of 100 pixels and rows of 44 without gaps. The area shows 440 pixels of the grid.
const box = (top: number, height: number, width = 1_200) =>
  ({
    ...{ left: 0, top, width, height },
    ...{ right: width, bottom: top + height },
  }) as DOMRect;

const half = (id: string, x: number, y: number, h = 1): AppBlock => ({
  ...note(id, y),
  ...{ x, w: 6, h },
});
const blocks = [half("a", 0, 0), half("b", 0, 1, 2), half("c", 6, 0)];

let area: HTMLElement;
let grid: HTMLElement;
let frames: FrameRequestCallback[];
const nextFrame = () => frames.splice(0).forEach((run) => run(0));

beforeEach(() => {
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) =>
    frames.push(run),
  );
  vi.stubGlobal("cancelAnimationFrame", () => void (frames = []));
  area = document.createElement("main");
  grid = document.createElement("div");
  area.append(grid);
  document.body.append(area);
  let top = 0;
  area.scrollBy = ((_x: number, y: number) => {
    top = Math.max(0, top + y);
  }) as typeof area.scrollBy;
  Object.defineProperty(area, "scrollTop", { get: () => top });
  area.getBoundingClientRect = () => box(0, 440);
  grid.getBoundingClientRect = () => box(-top, 2_000);
  for (const { id, x, y, w, h } of blocks) {
    const element = document.createElement("div");
    element.dataset.block = id;
    element.getBoundingClientRect = () => ({
      ...box(y * 44 - top, h * 44, w * 100),
      left: x * 100,
    });
    grid.append(element);
  }
});
afterEach(() => {
  area.remove();
  vi.unstubAllGlobals();
});

const point = (clientX: number, clientY: number) => ({
  ...{ clientX, clientY, pointerId: 1, pointerType: "touch", button: 0 },
});
const send = (type: string, x = 0, y = 0, more: object = {}) =>
  window.dispatchEvent(
    Object.assign(new Event(type), { ...point(x, y), ...more }),
  );
function pickUp(how: Moving, block = blocks[0]!, x = 50, y = 20) {
  const drag = createBlockDrag();
  const onDrop = vi.fn();
  const chip = document.createElement("div");
  chip.hidden = true;
  drag.start(point(x, y), how, { block, blocks, grid, area, chip, onDrop });
  const places = () =>
    Object.fromEntries(
      [...(drag.getLaid()?.places ?? [])].map(([id, { x, y, w, h }]) => [
        id.replace(/0+$/, ""),
        [x, y, w, h],
      ]),
    );
  return { drag, onDrop, chip, places };
}

describe("a block on its way", () => {
  it("lands where its corner is closest, and others come back behind it", () => {
    const { drag, onDrop, places } = pickUp("move");
    send("pointermove", 52, 21);
    expect(drag.getLaid()).toBeNull();
    send("pointermove", 50, 64);
    expect(places()).toEqual({
      ...{ a: [0, 1, 6, 1], b: [0, 2, 6, 2], c: [6, 0, 6, 1] },
    });
    send("pointermove", 260, 152);
    expect(places()).toEqual({
      ...{ a: [2, 3, 6, 1], b: [0, 1, 6, 2], c: [6, 0, 6, 1] },
    });
    // The block itself follows the pointer.
    const { style } = grid.firstElementChild as HTMLElement;
    expect([style.left, style.top]).toEqual(["210px", "132px"]);
    send("pointerup", 260, 152);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ x: 2, y: 3, w: 6, h: 1 }),
    );
    expect(drag.getLaid()).toBeNull();
    expect([style.left, style.top]).toEqual(["", ""]);
  });

  it("changes its size at its corner, within the page", () => {
    const { onDrop, places } = pickUp("size", blocks[0], 600, 44);
    send("pointermove", 420, 130);
    expect(places()).toMatchObject({ a: [0, 0, 4, 3], b: [0, 3, 6, 2] });
    send("pointermove", 5_000, -500);
    expect(places()).toMatchObject({ a: [0, 0, 12, 1], c: [6, 1, 6, 1] });
    send("pointerup");
    expect(onDrop).toHaveBeenCalledWith(
      expect.objectContaining({ w: 12, h: 1 }),
    );
  });

  it("lets nobody know until something changes", () => {
    const { drag } = pickUp("move");
    const listener = vi.fn();
    drag.subscribe(listener);
    for (let x = 60; x < 140; x += 5) send("pointermove", x, 20);
    // The first place, and one column further.
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["Escape", () => send("keydown", 0, 0, { key: "Escape" })],
    ["a lost pointer", () => send("pointercancel")],
    ["a window that is left", () => send("blur")],
    [
      "a mouse that was let go elsewhere",
      () => send("pointermove", 9, 9, { pointerType: "mouse", buttons: 0 }),
    ],
  ])("ends without a trace with %s", (_name, end) => {
    const { drag, onDrop } = pickUp("move");
    send("pointermove", 300, 200);
    expect(drag.getLaid()).not.toBeNull();
    end();
    send("pointermove", 300, 300);
    send("pointerup", 300, 300);
    expect(drag.getLaid()).toBeNull();
    expect(onDrop).not.toHaveBeenCalled();
  });

  it("does not hear of another finger", () => {
    const { drag, onDrop } = pickUp("move");
    send("pointermove", 300, 200, { pointerId: 2 });
    send("pointerup", 300, 200, { pointerId: 2 });
    expect(drag.getLaid()).toBeNull();
    send("pointermove", 50, 200);
    send("pointerup", 50, 200);
    expect(onDrop).toHaveBeenCalledTimes(1);
  });

  it("goes on with the page that scrolls along at the edge", () => {
    const { places } = pickUp("move");
    send("pointermove", 50, 380);
    const { style } = grid.firstElementChild as HTMLElement;
    expect([places().a![1], style.top]).toEqual([8, "360px"]);
    for (let n = 0; n < 4; n++) nextFrame();
    expect(area.scrollTop).toBe(48);
    // Under the pointer as before, which has not moved.
    expect(parseFloat(style.top) - area.scrollTop).toBe(360);
    expect(places().a![1]).toBe(9);
    // Not without an end.
    for (let n = 0; n < 20; n++) nextFrame();
    expect(places().a![1]).toBe(9);
  });

  it("lands nowhere as long as a new one is not over the page", () => {
    const wanted = { ...note("new", 0), w: 4, h: 2 } as AppBlock;
    const { drag, onDrop, chip, places } = pickUp("new", wanted, 1_300, 300);
    send("pointermove", 1_290, 300);
    expect(chip.hidden).toBe(false);
    expect(drag.getLaid()).toBeNull();
    send("pointermove", 200, 60);
    expect(places()).toMatchObject({ new: [0, 1, 4, 2], b: [0, 3, 6, 2] });
    send("pointermove", 1_290, 300);
    expect(drag.getLaid()).toBeNull();
    send("pointerup", 1_290, 300);
    expect(onDrop).not.toHaveBeenCalled();
    expect(chip.hidden).toBe(true);
  });
});
