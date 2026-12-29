import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { COLORS } from "@/lib/catalogs/rules";
import { COLLAB_COLORS } from "@/lib/pages/collab-protocol";
import { CALLOUT_TONES, PALETTE } from "@/lib/pages/format/types";
import { CHART_COLORS } from "./chart/drawing";
import { THEME_COLORS } from "./theme";

const css = readFileSync(
  fileURLToPath(new URL("../globals.css", import.meta.url)),
  "utf8",
);
const tokens = new Map(
  [
    ...css.matchAll(
      /--([a-z-]+): light-dark\((#[0-9a-f]{6}), (#[0-9a-f]{6})\);/g,
    ),
  ].map((match) => [match[1]!, { light: match[2]!, dark: match[3]! }]),
);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const c = parseInt(hex.slice(at, at + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high! + 0.05) / (low! + 0.05);
}

const SURFACES = [
  "bg",
  "ground",
  "surface",
  "raise",
  "hover",
  "active",
  "accent-soft",
];
const SOFT = ["positive-soft", "negative-soft", "notice-soft"];
const pairs = (fronts: string[], backs: string[]) =>
  fronts.flatMap((front) => backs.map((back) => [front, back] as const));

const PAGE_COLORS = [
  "gray",
  "brown",
  "orange",
  "yellow",
  "green",
  "blue",
  "purple",
  "pink",
  "red",
];
// In the content of pages a picked colour can stand on every surface, notice and highlight.
const INKS = PAGE_COLORS.map((name) => `ink-${name}`);
const MARKED = PAGE_COLORS.map((name) => `mark-${name}`);

const INSTANCE = ["ground", "strip", "hover", "active"].map(
  (name) => `instance-${name}`,
);

const TEXT = [
  ...pairs(INKS, [...SURFACES, ...SOFT, ...MARKED]),
  ...pairs(["fg", "muted", "accent"], MARKED),
  ...pairs(["accent"], SOFT),
  ...pairs(
    ["fg", "muted", "faint", "accent", "positive", "negative", "notice"],
    SURFACES,
  ),
  ...pairs(["fg", "muted"], SOFT),
  ...["positive", "negative", "notice"].map(
    (tone) => [tone, `${tone}-soft`] as const,
  ),
  ...pairs(["variable"], [...SURFACES, "variable-soft", "mark-yellow"]),
  ...pairs(["notice"], ["mark-yellow"]),
  ...pairs(["fg", "instance-muted", "instance-faint"], INSTANCE),
  ...pairs(["accent"], ["instance-ground"]),
  ["instance-fg", "instance"] as const,
  ["accent-fg", "accent"] as const,
  ["bg", "fg"] as const,
  ...pairs(["swipe-fg"], ["swipe", "swipe-positive", "swipe-negative"]),
];
// Outlines of controls and of the focus, and the colours of the status shapes.
const SHAPES = [
  ...pairs(
    [
      "control",
      "accent",
      "negative",
      "positive",
      "notice",
      "faint",
      "fg",
      "muted",
    ],
    [...SURFACES, ...SOFT],
  ),
  ...pairs(["instance-control", "accent", "notice"], INSTANCE),
];
// Parts of a chart lie on the content alone.
const PARTS = pairs(
  [...CHART_COLORS, "neutral"].map((name) => `chart-${name}`),
  ["bg"],
);

describe.each(["light", "dark"] as const)("colours in %s", (scheme) => {
  const color = (name: string) => {
    const token = tokens.get(name);
    if (!token) throw new Error(`no token --${name} in globals.css`);
    return token[scheme];
  };

  it.each(TEXT)("text --%s on --%s reaches 4.5:1", (front, back) => {
    expect(contrast(color(front), color(back))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([...SHAPES, ...PARTS])(
    "shape --%s on --%s reaches 3:1",
    (front, back) => {
      expect(contrast(color(front), color(back))).toBeGreaterThanOrEqual(3);
    },
  );

  it("knows every colour of who is on a page", () => {
    for (const name of COLLAB_COLORS) color(`ink-${name}`);
  });

  it("gives the browser chrome the background", () => {
    expect(THEME_COLORS[scheme]).toBe(color("bg"));
  });
});

describe("status labels", () => {
  // As in the label: color-mix(in srgb, ink 14%, surface).
  const tint = (ink: string, surface: string) =>
    "#" +
    [1, 3, 5]
      .map((at) =>
        Math.round(
          parseInt(ink.slice(at, at + 2), 16) * 0.14 +
            parseInt(surface.slice(at, at + 2), 16) * 0.86,
        )
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");

  it.each(COLORS)("keeps %s readable on its tint, light and dark", (color) => {
    const ink = tokens.get(`ink-${color}`)!;
    const surface = tokens.get("surface")!;
    for (const theme of ["light", "dark"] as const) {
      expect(
        contrast(ink[theme], tint(ink[theme], surface[theme])),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("callouts", () => {
  it.each(PALETTE)("%s: a rule, readable text and icon", (name) => {
    expect(css).toContain(`aside[data-tone="${name}"]`);
    for (const theme of ["light", "dark"] as const) {
      const mark = tokens.get(`mark-${name}`)![theme];
      for (const front of ["fg", `ink-${name}`]) {
        const color = tokens.get(front)![theme];
        expect(contrast(color, mark)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("have a colour of the palette for every kind that has one", () => {
    for (const name of Object.values(CALLOUT_TONES)) {
      expect(PALETTE).toContain(name);
    }
  });
});
