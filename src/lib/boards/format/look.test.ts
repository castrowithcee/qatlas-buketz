import { expect, it } from "vitest";
import { appStateOf, isColor, lookOf } from "./look";

it("holds only what a board can have", () => {
  const state = (background: string, gridSize: number | null) =>
    lookOf({
      viewBackgroundColor: background,
      gridSize,
      gridModeEnabled: true,
    });
  expect(state("#FFC9C9", 20)).toEqual({
    background: "#FFC9C9",
    gridSize: 20,
    gridEnabled: true,
  });
  expect(state('red" onload="x', -3)).toMatchObject({
    background: "#ffffff",
    gridSize: null,
  });
  expect(state("transparent", 1e9)).toMatchObject({
    background: "transparent",
    gridSize: 1000,
  });
  expect(lookOf(appStateOf(state("blue", 7.4)))).toEqual(state("blue", 7));
  expect(isColor("url(//x)")).toBe(false);
});
