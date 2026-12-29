// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { createLogView, type LogControl, type Look } from "./log-view";

const ROOM = 600;

/** A list as the browser lays it out: rows of these heights, of which `view` chooses the drawn ones. */
function listOf(heights: Map<string, number>) {
  const view = createLogView();
  const box = document.createElement("div");
  Object.defineProperty(box, "clientHeight", { value: ROOM });
  const drawn = (rows: string[]) => {
    const { key, above, below } = view.snapshot();
    const at = key === null ? -1 : rows.indexOf(key);
    const middle = at < 0 ? rows.length - 1 : at;
    return rows.slice(Math.max(0, middle - above), middle + below + 1);
  };
  /** As React does: until nothing more is to be drawn. */
  function show(rows: string[], isComplete = true) {
    for (let i = 0; i < 20; i++) {
      const now = drawn(rows);
      box.replaceChildren(
        ...now.map((key) => {
          const row = document.createElement("div");
          row.dataset.row = key;
          row.getBoundingClientRect = () =>
            ({ height: heights.get(key)! }) as DOMRect;
          return row;
        }),
      );
      view.settle(box, rows, isComplete);
      if (now.join() === drawn(rows).join()) return;
    }
    throw new Error("It never comes to rest");
  }
  return { view, box, show, drawn };
}

const keysOf = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => `m${from + i}`);
const evenly = (height: number, to = 1_000) =>
  new Map(keysOf(1, to).map((key) => [key, height]));

/** Where the upper edge of a row is in the window, by the true heights. */
function placeOf(
  key: string,
  rows: string[],
  heights: Map<string, number>,
  drawn: string[],
  view: LogControl,
  box: HTMLElement,
) {
  const at = rows.indexOf(key);
  let fromEnd = 0;
  rows.slice(at).forEach((row, i) => {
    fromEnd += drawn.includes(row)
      ? heights.get(row)!
      : view.heightOf(rows, at + i, at + i + 1);
  });
  return ROOM - (fromEnd + box.scrollTop);
}

describe("the view of a long list", () => {
  it("stays at the end while something comes, and draws only what is around it", () => {
    const rows = keysOf(1, 400);
    const { view, box, show, drawn } = listOf(evenly(40));
    view.go("end");
    show(rows);
    show([...rows, "m401"]);
    expect(box.scrollTop).toBeCloseTo(0);
    expect(view.snapshot().isAtEnd).toBe(true);
    expect(drawn([...rows, "m401"]).at(-1)).toBe("m401");
    expect(drawn(rows).length).toBeLessThan(150);
  });

  it("does not take somebody back to the end who has just scrolled away", () => {
    const rows = keysOf(1, 400);
    const { view, box, show } = listOf(evenly(40));
    view.go("end");
    show(rows);
    box.scrollTop = -300;
    // Something is drawn before the browser tells of the scrolling.
    show(rows);
    expect(box.scrollTop).toBe(-300);
  });

  it("holds what is read when something comes below, grows or is let go", () => {
    const heights = evenly(40);
    const rows = keysOf(201, 400);
    const { view, box, show, drawn } = listOf(heights);
    view.go("end");
    show(rows);
    box.scrollTop = -3_000;
    view.scrolled();
    show(rows);
    const place = (now: string[]) =>
      placeOf("m335", now, heights, drawn(now), view, box);
    const before = place(rows);
    const longer = [...rows, "m401", "m402"];
    show(longer);
    expect(place(longer)).toBeCloseTo(before);
    // A page above moves nothing by itself, so nothing is corrected.
    const at = box.scrollTop;
    const older = [...keysOf(151, 200), ...longer];
    show(older);
    expect(box.scrollTop).toBe(at);
    heights.set("m350", 400);
    show(older);
    expect(place(older)).toBeCloseTo(before);
    const cut = older.slice(0, 200);
    show(cut, false);
    expect(place(cut)).toBeCloseTo(before);
    expect(view.snapshot()).toMatchObject({ isAtEnd: false, isFar: true });
  });

  it("does not take the end of a page for the end", () => {
    const heights = evenly(40);
    const { view, box, show, drawn } = listOf(heights);
    view.go({ key: "m50", at: "center" });
    show(keysOf(1, 60), false);
    const before = placeOf(
      "m55",
      keysOf(1, 60),
      heights,
      drawn(keysOf(1, 60)),
      view,
      box,
    );
    const rows = keysOf(1, 110);
    show(rows);
    expect(placeOf("m55", rows, heights, drawn(rows), view, box)).toBeCloseTo(
      before,
    );
    expect(view.snapshot().isAtEnd).toBe(false);
  });

  it.each([17, 90, 700])(
    "leads to a row whatever the heights between are, here %d",
    (height) => {
      const heights = evenly(height);
      const rows = keysOf(1, 400);
      const { view, box, show, drawn } = listOf(heights);
      const looks: Look[] = [];
      view.listen((look) => looks.push(look));
      view.go("end");
      show(rows);
      view.go({ key: "m100", at: "center", isLit: true });
      show(rows);
      const top = placeOf("m100", rows, heights, drawn(rows), view, box);
      expect(top).toBeCloseTo(height > ROOM ? 24 : (ROOM - height) / 2);
      expect(view.snapshot().lit).toBe("m100");
      expect(looks.at(-1)!.whole).not.toBe("m400");
    },
  );

  it("tells nothing before it was led somewhere", () => {
    const { view, show } = listOf(evenly(40));
    const looks: Look[] = [];
    view.listen((look) => looks.push(look));
    show(keysOf(1, 50));
    expect(looks).toEqual([]);
    view.go("end");
    expect(looks.at(-1)).toMatchObject({ whole: "m50", isNearBottom: true });
  });
});
