/** Colors somebody chose for a symbol, made readable on every surface in light and dark. */

type Scheme = "light" | "dark";

/** Per scheme the surface of globals.css that is closest to the text, so the hardest one. */
export const HARDEST_SURFACE = { light: "#e1e6ee", dark: "#2b3038" } as const;
/** --surface, what the tint of a tile is mixed into. */
export const TILE_BASE = { light: "#ffffff", dark: "#1f2228" } as const;
const TOWARDS = { light: "#000000", dark: "#ffffff" } as const;
const TINT = 0.18;

const channels = (color: string) =>
  [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));

/** `share` of the first color, the rest of the second one. Both #rrggbb. */
function mix(color: string, other: string, share: number): string {
  const others = channels(other);
  return `#${channels(color)
    .map((value, at) =>
      Math.round(value * share + others[at]! * (1 - share))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

function luminance(color: string): number {
  const [r, g, b] = channels(color).map((value) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(one: string, other: string): number {
  const [low, high] = [luminance(one), luminance(other)].sort((a, b) => a - b);
  return (high! + 0.05) / (low! + 0.05);
}

/** The color itself where it can be read on `ground`, else moved towards black or white until it can. */
export function readable(
  color: string,
  ground: string,
  scheme: Scheme,
  ratio: number,
): string {
  for (let share = 1; share > 0; share -= 0.05) {
    const next = mix(color, TOWARDS[scheme], share);
    if (contrast(next, ground) >= ratio) return next;
  }
  return TOWARDS[scheme];
}

const inBoth = (of: (scheme: Scheme) => string) =>
  `light-dark(${of("light")}, ${of("dark")})`;

/** 3:1 is what a sign needs, 4.5:1 a text. */
export const signColor = (color: string, ratio: 3 | 4.5 = 3) =>
  inBoth((scheme) => readable(color, HARDEST_SURFACE[scheme], scheme, ratio));

export const tileTint = (color: string, scheme: Scheme) =>
  mix(color, TILE_BASE[scheme], TINT);

/** A sign on a faint tint of its own color. */
export const tintedTile = (color: string) => ({
  background: inBoth((scheme) => tileTint(color, scheme)),
  color: inBoth((scheme) =>
    readable(color, tileTint(color, scheme), scheme, 3),
  ),
});

/** Something white on the color as it is, or black where white could not be read. */
export const filledTile = (color: string, ratio: 3 | 4.5) => ({
  background: color,
  color: contrast("#ffffff", color) >= ratio ? "#ffffff" : "#000000",
});
