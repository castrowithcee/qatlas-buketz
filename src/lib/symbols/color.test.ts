import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PALETTE, SYMBOL_COLORS } from "./rules";
import {
  contrast,
  filledTile,
  HARDEST_SURFACE,
  readable,
  signColor,
  TILE_BASE,
  tileTint,
  tintedTile,
} from "./color";

const css = readFileSync(
  fileURLToPath(new URL("../../app/globals.css", import.meta.url)),
  "utf8",
);
function token(name: string) {
  const [, light, dark] = new RegExp(
    `--${name}: light-dark\\((#[0-9a-f]{6}), (#[0-9a-f]{6})\\)`,
  ).exec(css)!;
  return { light: light!, dark: dark! };
}
const SURFACES = [
  "bg",
  "ground",
  "surface",
  "raise",
  "hover",
  "active",
  "accent-soft",
].map(token);
const COLORS = [
  ...SYMBOL_COLORS,
  ...Object.values(PALETTE),
  "#ffffff",
  "#000000",
  "#ffff00",
  "#00ff00",
  "#0000ff",
];

const sides = (value: string) => {
  const [, light, dark] = /^light-dark\((.+), (.+)\)$/.exec(value)!;
  return { light: light!, dark: dark! };
};

it("knows the tokens it is made for", () => {
  expect(token("active")).toEqual(HARDEST_SURFACE);
  expect(token("surface")).toEqual(TILE_BASE);
  for (const [name, value] of Object.entries(PALETTE)) {
    expect(css).toContain(`--label-${name}: ${value};`);
  }
});

describe.each(["light", "dark"] as const)("a chosen color in %s", (scheme) => {
  it.each(COLORS)("%s can be read on every surface", (color) => {
    for (const surface of SURFACES) {
      for (const ratio of [3, 4.5] as const) {
        const shown = sides(signColor(color, ratio))[scheme];
        expect(contrast(shown, surface[scheme])).toBeGreaterThanOrEqual(ratio);
      }
    }
  });

  it.each(COLORS)("%s can be seen on its own tint", (color) => {
    const tile = tintedTile(color);
    const [front, back] = [tile.color, tile.background].map(
      (value) => sides(value)[scheme],
    );
    expect(back).toBe(tileTint(color, scheme));
    expect(contrast(front!, back!)).toBeGreaterThanOrEqual(3);
  });
});

it.each(COLORS)("%s carries a letter", (color) => {
  const tile = filledTile(color, 4.5);
  expect(contrast(tile.color, tile.background)).toBeGreaterThanOrEqual(4.5);
});

it("leaves a color alone that can be read as it is", () => {
  expect(readable("#2f5fd0", "#ffffff", "light", 4.5)).toBe("#2f5fd0");
});
