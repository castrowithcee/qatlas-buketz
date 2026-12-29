import { z } from "zod";
import { PALETTE, type PaletteColor } from "@/lib/pages/format/types";
import {
  contrast,
  filledTile,
  HARDEST_SURFACE,
  readable,
} from "@/lib/symbols/color";
import type { AppDocument } from "./schema";

/** A name of the palette or #rrggbb. Nothing else, so that no CSS is ever stored. */
export const blockColorSchema = z.union([
  z.enum(PALETTE),
  z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .toLowerCase(),
]);
export type BlockColor = z.output<typeof blockColorSchema>;
export type BlockColors = { fill?: string; textColor?: string };

export const isFreeColor = (color: string) => color.startsWith("#");

/** Light and dark, the same as --ink-* and --mark-* in globals.css. colors.test.ts compares them. */
export const INK: Record<PaletteColor, readonly [string, string]> = {
  gray: ["#4a515e", "#b9bfcc"],
  brown: ["#74462a", "#dcb08d"],
  red: ["#9a1f2c", "#ffa3aa"],
  coral: ["#af421e", "#f59d82"],
  orange: ["#864600", "#f4b070"],
  amber: ["#8d5b05", "#dbaa6d"],
  yellow: ["#665100", "#e5c75a"],
  lime: ["#586d05", "#a6bc6f"],
  green: ["#1b5e31", "#83d39d"],
  mint: ["#037453", "#7cc1a3"],
  teal: ["#0d5b59", "#74d6d2"],
  cyan: ["#016f82", "#6fbfd2"],
  sky: ["#056c9a", "#78bbe4"],
  blue: ["#1f4fad", "#9dbbff"],
  indigo: ["#495bc8", "#9bb0ff"],
  violet: ["#6953c4", "#b2a9fe"],
  purple: ["#63339e", "#caabf4"],
  magenta: ["#a23a9d", "#e998e2"],
  pink: ["#932560", "#f4a1cb"],
  rose: ["#af3c57", "#f699a7"],
};
export const MARK: Record<PaletteColor, readonly [string, string]> = {
  gray: ["#e9ebf0", "#2c313b"],
  brown: ["#f3e6dc", "#3a2a20"],
  red: ["#fde3e4", "#421d22"],
  coral: ["#ffe4dc", "#412117"],
  orange: ["#fde6d2", "#40280f"],
  amber: ["#f9e8d3", "#392710"],
  yellow: ["#fbf0c0", "#383010"],
  lime: ["#e6efd5", "#272f12"],
  green: ["#ddf2e2", "#16331f"],
  mint: ["#dbf1e6", "#173127"],
  teal: ["#d8f0ef", "#143130"],
  cyan: ["#d7f0f6", "#113037"],
  sky: ["#d9eefd", "#152e3e"],
  blue: ["#dfe9fd", "#182a4d"],
  indigo: ["#e3eaff", "#222947"],
  violet: ["#e9e8ff", "#2a2645"],
  purple: ["#ede3fb", "#2d2144"],
  magenta: ["#f9e3f6", "#3b2138"],
  pink: ["#fbe2ef", "#3f1f31"],
  rose: ["#ffe2e6", "#411f25"],
};
/** --fg */
const FG = ["#15181d", "#f1f3f6"] as const;

/**
 * Whether the text of a block is hard to read (below 4.5:1) on its surface, for light and dark apart. A free text
 * color without a fill is made readable when shown, so it never is.
 */
export function hardToRead({ fill, textColor }: BlockColors) {
  const judge = (scheme: "light" | "dark") => {
    const at = scheme === "light" ? 0 : 1;
    const ground = !fill
      ? HARDEST_SURFACE[scheme]
      : isFreeColor(fill)
        ? fill
        : MARK[fill as PaletteColor][at];
    let text: string;
    if (!textColor)
      text = fill && isFreeColor(fill) ? filledTile(fill, 4.5).color : FG[at];
    else if (!isFreeColor(textColor)) text = INK[textColor as PaletteColor][at];
    else text = fill ? textColor : readable(textColor, ground, scheme, 4.5);
    return contrast(text, ground) < 4.5;
  };
  return { light: judge("light"), dark: judge("dark") };
}

/** The free colors that blocks of the app have, those of the last blocks first, as these were likely added last. */
export function recentColors({ pages }: AppDocument, limit = 8): string[] {
  const used = pages
    .flatMap(({ blocks }) => blocks)
    .reverse()
    .flatMap((block) => [
      "color" in block ? block.color : undefined,
      "fill" in block ? block.fill : undefined,
      "textColor" in block ? block.textColor : undefined,
    ])
    .filter((color) => color !== undefined && isFreeColor(color));
  return [...new Set(used as string[])].slice(0, limit);
}
