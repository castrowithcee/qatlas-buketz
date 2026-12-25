// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Chart } from "./chart";
import { drawingOf, partOf, seriesOf } from "./test-drawing";

beforeAll(() => {
  HTMLElement.prototype.showPopover = () => {};
});
afterEach(cleanup);

const marks = () => [
  ...document.querySelectorAll<HTMLElement>("button[data-mark]"),
];
const rows = () =>
  [...document.querySelectorAll("table tr")].map((row) =>
    [...row.children].map((cell) => cell.textContent),
  );
const tooltip = () => document.querySelector("[role=tooltip]")?.textContent;
const KINDS = ["column", "bar", "line", "ring"] as const;

describe.each(KINDS)("a %s chart", (kind) => {
  it("names every part with its whole number and tells which one was pressed", () => {
    const onPick = vi.fn();
    render(<Chart drawing={drawingOf({ kind })} onPick={onPick} />);
    const mark = screen.getByRole("button", {
      name: "Rot: 1.234,5, 1 Einträge, Einträge zeigen",
    });
    fireEvent.click(mark);
    expect(onPick).toHaveBeenLastCalledWith({
      group: "Rot",
      second: undefined,
    });
    // So that whatever opens gives the focus back to it.
    expect(document.activeElement).toBe(mark);
  });

  it("is one stop for the tab key, and the arrows go on from there", () => {
    render(<Chart drawing={drawingOf({ kind })} onPick={() => {}} />);
    expect(marks().map(({ tabIndex }) => tabIndex)).toEqual([0, -1]);
    marks()[0]!.focus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(marks()[1]);
    expect(marks().map(({ tabIndex }) => tabIndex)).toEqual([-1, 0]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(marks()[0]);
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(marks()[1]);
  });

  it("has nothing to press without a function for it, and the same numbers", () => {
    render(<Chart drawing={drawingOf({ kind })} />);
    expect(document.querySelector("button")).toBeNull();
    expect(rows()).toEqual([
      ["Art", "Bestand", "Einträge"],
      ["Rot", "1.234,5", "1"],
      ["Weiß", "20", "1"],
    ]);
  });

  it("says that there are no values in place of an empty area", () => {
    for (const parts of [[], [partOf("Rot", null)]]) {
      render(<Chart drawing={drawingOf({ kind, parts })} />);
      expect(document.body.textContent).toBe("Dazu gibt es noch keine Werte.");
      cleanup();
    }
  });
});

describe("the tooltip", () => {
  it("shows the whole number below the pointer, until it leaves", () => {
    render(<Chart drawing={drawingOf()} onPick={() => {}} />);
    fireEvent.pointerMove(marks()[0]!, { pointerType: "mouse" });
    expect(tooltip()).toBe("1.234,5Rot, 1 Einträge");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(tooltip()).toBeUndefined();
    fireEvent.pointerMove(marks()[1]!, { pointerType: "touch" });
    expect(tooltip()).toBeUndefined();
  });
});

describe("series", () => {
  const series = [seriesOf("2025", 3), seriesOf("2026", 4, "orange")];
  const split = (...amounts: number[]) =>
    amounts.map((amount) => ({ count: amount === 0 ? 0 : 1, amount }));
  const drawing = drawingOf({
    series,
    parts: [
      partOf("Rot", 3, { split: split(1, 2) }),
      partOf("Weiß", 2, { split: split(0, 2) }),
      partOf("Rosé", 2, { split: split(2, 0) }),
    ],
  });
  const current = () => document.activeElement!.getAttribute("aria-label");

  it.each(["column", "bar", "line"] as const)(
    "of a %s chart have a legend and a column each in the table",
    (kind) => {
      const onPick = vi.fn();
      render(<Chart drawing={{ ...drawing, kind }} onPick={onPick} />);
      expect(screen.getByRole("list", { name: "Legende" }).textContent).toBe(
        "2025~32026~4",
      );
      expect(rows().slice(0, 2)).toEqual([
        ["Art", "2025", "2026", "Gesamt", "Einträge"],
        ["Rot", "1", "2", "3", "1"],
      ]);
      fireEvent.click(marks()[1]!);
      expect(onPick).toHaveBeenLastCalledWith({ group: "Rot", second: "2026" });
    },
  );

  it("are crossed by one pair of arrows and the parts by the other", () => {
    render(<Chart drawing={drawing} onPick={() => {}} />);
    marks()[0]!.focus();
    const press = (key: string) =>
      fireEvent.keyDown(document.activeElement!, { key });
    press("ArrowDown");
    expect(current()).toMatch(/^Rot, 2026: 2/);
    press("ArrowDown");
    expect(current()).toMatch(/^Rot, 2026/);
    press("ArrowRight");
    expect(current()).toMatch(/^Weiß, 2026/);
    // It has none of the same.
    press("ArrowRight");
    expect(current()).toMatch(/^Rosé, 2025/);
  });
});

it("draws amounts below 0 from the line of 0 downwards", () => {
  const parts = [partOf("Rot", 10), partOf("Weiß", -5)];
  render(<Chart drawing={drawingOf({ parts })} />);
  const bars = [...document.querySelectorAll<HTMLElement>("[data-bar]")].map(
    ({ style }) => [parseFloat(style.bottom), parseFloat(style.height)],
  );
  expect(bars[0]![0]).toBeCloseTo(100 / 3);
  expect(bars[0]![1]).toBeCloseTo(200 / 3);
  expect(bars[1]).toEqual([0, expect.closeTo(100 / 3)]);
});

it("breaks a line where there is no value, and names what is not on it", () => {
  const onPick = vi.fn();
  const parts = [
    partOf("Früher (3)", 7, { isAside: true }),
    partOf("Mai", 1),
    partOf("Juni", null, { count: 0 }),
    partOf("Juli", 2),
  ];
  render(
    <Chart drawing={drawingOf({ kind: "line", parts })} onPick={onPick} />,
  );
  // An area and a line for each side of the gap.
  expect(document.querySelectorAll("svg path")).toHaveLength(4);
  expect(marks()).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: /^Früher \(3\): 7,/ }));
  expect(onPick).toHaveBeenCalledWith({ group: "Früher (3)" });
  expect(rows()).toHaveLength(5);
});

it("says what a ring leaves out", () => {
  const parts = [
    partOf("Rot", 3),
    partOf("Weiß", 1),
    partOf("Rosé", 0),
    partOf("Sekt", -2),
  ];
  render(<Chart drawing={drawingOf({ kind: "ring", parts })} />);
  expect(document.querySelectorAll("svg circle")).toHaveLength(2);
  expect(document.body.textContent).toContain(
    "Nicht dabei: Rosé (0), Sekt (-2).",
  );
  expect(document.body.textContent).toContain("75\u00a0%");
  cleanup();
  render(
    <Chart drawing={drawingOf({ kind: "ring", parts: [partOf("Rosé", 0)] })} />,
  );
  expect(document.querySelector("svg")).toBeNull();
  expect(document.body.textContent).toContain("Nicht dabei: Rosé (0).");
});

it("shows a single number with what it is about", () => {
  const onPick = vi.fn();
  const drawing = drawingOf({
    kind: "number",
    parts: [],
    caption: "Bestand aus 2 Einträgen",
  });
  render(<Chart drawing={drawing} onPick={onPick} />);
  const number = screen.getByRole("button");
  expect(number.textContent).toBe("1.254,5");
  expect(document.body.textContent).toContain("Bestand aus 2 Einträgen");
  expect(document.querySelector("table")).toBeNull();
  fireEvent.click(number);
  expect(onPick).toHaveBeenCalledWith({ group: undefined, second: undefined });
});
