"use client";

import { ColorPicker } from "./color-picker";
import { ColorRow } from "./color-row";

const LABEL = "Eigene Farbe";

/** The row of the symbol window that opens the color picker. */
export function OwnColor({
  value,
  isOwn,
  onChange,
}: {
  value: string;
  /** The color is none of the offered ones. */
  isOwn: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <ColorRow
      label={LABEL}
      note={isOwn ? `${value}, gewählt` : undefined}
      swatch={value}
    >
      <ColorPicker value={value} onChange={onChange} label={LABEL} />
    </ColorRow>
  );
}
