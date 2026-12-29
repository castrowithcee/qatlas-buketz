import type { ChangeEventHandler } from "react";
import { COLORS, type Color } from "@/lib/catalogs/rules";
import { Select } from "./select";

export const COLOR_LABELS: Record<Color, string> = {
  gray: "Grau",
  red: "Rot",
  orange: "Orange",
  yellow: "Gelb",
  green: "Grün",
  teal: "Türkis",
  blue: "Blau",
  purple: "Violett",
  pink: "Pink",
};

export const COLOR_VALUES: Record<Color, string> = {
  gray: "var(--label-gray)",
  red: "var(--label-red)",
  orange: "var(--label-orange)",
  yellow: "var(--label-yellow)",
  green: "var(--label-green)",
  teal: "var(--label-teal)",
  blue: "var(--label-blue)",
  purple: "var(--label-purple)",
  pink: "var(--label-pink)",
};

export const COLOR_OPTIONS = COLORS.map((id) => ({
  id,
  name: COLOR_LABELS[id],
}));

export function ColorSelect({
  value,
  ...select
}: {
  /** The preset choice. */
  value?: Color;
  empty?: string;
  onChange?: ChangeEventHandler<HTMLSelectElement>;
}) {
  return (
    <Select
      {...select}
      label="Farbe"
      name="color"
      defaultValue={value}
      options={COLOR_OPTIONS.map((option) => ({
        ...option,
        sign: <ColorDot color={option.id} />,
      }))}
    />
  );
}

/** A color of the palette, or any CSS color. */
export function ColorDot({ color }: { color: Color | (string & {}) }) {
  return (
    <span
      aria-hidden
      className="inline-block size-3 shrink-0 rounded-full"
      style={{ background: COLOR_VALUES[color as Color] ?? color }}
    />
  );
}
