/** What a symbol may be. Without database access and small, so client components can use it too. */

import { COLORS, type Color } from "@/lib/catalogs/rules";

export type SymbolTargetKind =
  "workspace" | "project" | "teamspace" | "base" | "page";
export type SymbolTarget = { kind: SymbolTargetKind; id: string };

/** What stands beside a name. Everything null: nothing was chosen. */
export type ShownSymbol = {
  /** A name of the library. */
  icon: string | null;
  /** #rrggbb, chosen by hand or from SYMBOL_COLORS. */
  color: string | null;
  /** The image to show instead of the icon, see symbolImagePath. */
  imageId: string | null;
  /** Of a project, its color as everything else shows it. Counts where color is null. */
  paletteColor: Color | null;
};
/** The same of a page, which has no color apart from it. */
export type PageSymbol = Omit<ShownSymbol, "paletteColor">;
/** By the id of the project, teamspace, base, workspace or page. Whatever has none is missing. */
export type ShownSymbols = Record<string, ShownSymbol>;

export type SymbolState = SymbolTarget & {
  icon: string | null;
  color: string | null;
  /** Whether the image is shown instead of the icon. */
  showsImage: boolean;
  /** Kept while the icon is shown, until somebody removes it. */
  image: { id: string; contentType: string; size: number } | null;
  /** An image that others do not see yet, only for whoever sent it. */
  pendingImage:
    | { state: "pending" }
    /** Discarded. */
    | { state: "blocked"; threat: string }
    | null;
  /** 0 until something was chosen for the first time. */
  version: number;
};

export const SYMBOL_COLORS = [
  "#dc4a4a",
  "#e8683a",
  "#c98a12",
  "#d8b11e",
  "#8fae2b",
  "#3f9b57",
  "#1f8f6b",
  "#1f9a97",
  "#0f7f96",
  "#3a9bd9",
  "#4a7fe0",
  "#2f5fd0",
  "#5b5bd6",
  "#8a6fd1",
  "#a855c7",
  "#d2559b",
  "#8c2f3f",
  "#8a5a3c",
  "#7c8493",
  "#3d4450",
] as const;

/** The color as it is stored, null when it is none. */
export function normalizeSymbolColor(input: string): string | null {
  return /^#[0-9a-f]{6}$/i.test(input) ? input.toLowerCase() : null;
}

/** The values of --label-* in src/app/globals.css. */
export const PALETTE: Record<Color, string> = {
  gray: "#7c8493",
  red: "#dc4a4a",
  orange: "#dd7a2b",
  yellow: "#c99a12",
  green: "#3f9b57",
  teal: "#1f9a97",
  blue: "#4a7fe0",
  purple: "#9163d6",
  pink: "#d2559b",
};

/** Oklab, in which distances are as large as they look. */
function oklab(color: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((at) => {
    const value = parseInt(color.slice(at, at + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** The color of the fixed palette that looks most like a normalized one. */
export function nearestPaletteColor(color: string): Color {
  const [lightness, a, b] = oklab(color);
  const distance = (name: Color) => {
    const [l, x, y] = oklab(PALETTE[name]);
    // A dark blue is a blue, not a gray.
    return Math.hypot((lightness - l) / 3, a - x, b - y);
  };
  return COLORS.reduce((best, name) =>
    distance(name) < distance(best) ? name : best,
  );
}

export const SYMBOL_IMAGE_MAX_BYTES = 256 * 1024;

/** The images a symbol can be, with the extension of their file. */
export const SYMBOL_IMAGE_TYPES = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
} as const;
export type SymbolImageType = keyof typeof SYMBOL_IMAGE_TYPES;

export const isSymbolImageType = (type: string): type is SymbolImageType =>
  Object.hasOwn(SYMBOL_IMAGE_TYPES, type);

const IMAGE_PREFIX = "/api/symbol-images/";

/** Where the interface loads an image. Every image has an id of its own, so it never changes. */
export const symbolImagePath = (imageId: string) => `${IMAGE_PREFIX}${imageId}`;

export const isSymbolImagePath = (pathname: string) =>
  pathname.startsWith(IMAGE_PREFIX);
