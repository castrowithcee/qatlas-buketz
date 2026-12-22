import type { Color, StatusCategory } from "@/lib/catalogs/rules";

export const CATEGORY_LABELS: Record<StatusCategory, string> = {
  open: "offen",
  done: "erledigt",
  discarded: "verworfen",
};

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
