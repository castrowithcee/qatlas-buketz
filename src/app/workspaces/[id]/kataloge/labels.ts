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

/** Mid tones that stand out on the light and the dark background. */
export const COLOR_VALUES: Record<Color, string> = {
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
