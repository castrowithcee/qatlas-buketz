import type { CSSProperties } from "react";
import { isFreeColor, type BlockColors } from "@/lib/apps/format/colors";
import { filledTile, signColor } from "@/lib/symbols/color";

/** The background and text color that a block is shown with. */
export function blockStyle({ fill, textColor }: BlockColors): CSSProperties {
  const text = !textColor
    ? fill &&
      (isFreeColor(fill) ? filledTile(fill, 4.5).color : "var(--theme-fg)")
    : !isFreeColor(textColor)
      ? `var(--ink-${textColor})`
      : // On a chosen surface it stays as chosen, the editor warns there.
        fill
        ? textColor
        : signColor(textColor, 4.5);
  return {
    ...(fill && {
      background: isFreeColor(fill) ? fill : `var(--mark-${fill})`,
    }),
    ...(text && { "--block-text": text }),
  };
}

export function buttonStyle(color: string): CSSProperties {
  const look = isFreeColor(color)
    ? filledTile(color, 4.5)
    : { background: `var(--ink-${color})`, color: "var(--bg)" };
  return { ...look, borderColor: look.background };
}
