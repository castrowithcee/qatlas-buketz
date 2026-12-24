import { signColor } from "@/lib/symbols/color";
import { symbolHref } from "@/lib/symbols/sprite";

/**
 * Gives the icons in the checked HTML of a page the address of their shapes, which only the build of
 * the interface knows, and a color that can be read. Text of a page cannot look like this, its
 * brackets are escaped, and so are the quotes in its attributes.
 */
export const withSymbols = (html: string): string =>
  html
    .replace(
      /(<svg data-part="symbol"[^<>]*) data-color="(#[0-9a-f]{6})"/g,
      (_, start: string, color: string) =>
        `${start} style="color: ${signColor(color)}"`,
    )
    .replace(
      /<use href="#symbol-([a-z0-9-]+)">/g,
      (_, name: string) => `<use href="${symbolHref(name)}">`,
    );
