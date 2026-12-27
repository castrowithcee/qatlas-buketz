import { SYMBOL_LIBRARY } from "@/lib/symbols/library";

/** In the order of SYMBOL_COLORS. */
export const COLOR_NAMES = [
  "Rot",
  "Orange",
  "Ocker",
  "Gelb",
  "Hellgrün",
  "Grün",
  "Smaragdgrün",
  "Türkis",
  "Petrol",
  "Hellblau",
  "Blau",
  "Dunkelblau",
  "Indigo",
  "Violett",
  "Lila",
  "Pink",
  "Weinrot",
  "Braun",
  "Grau",
  "Anthrazit",
];
const labelOf = (words: string) => {
  const [first = ""] = words.split(" ");
  return first[0]!.toUpperCase() + first.slice(1);
};
export const LABELS = new Map(
  SYMBOL_LIBRARY.flatMap(({ symbols }) =>
    symbols.map(([name, words]) => [name, labelOf(words)] as const),
  ),
);
