import type { LastChange } from "@/lib/pages";
import type { PageProtection } from "@/lib/pages/rules";
import type { PageSymbol } from "@/lib/symbols/rules";

/** A part of a level of the page tree, as the server and the API hand it over. */

/** The most the API gives at once. */
export const PAGES_PER_PART = 100;

export type TreePage = {
  id: string;
  title: string;
  version: number;
  hasChildren: boolean;
  protection?: PageProtection;
  symbol?: PageSymbol | null;
  lastChange?: LastChange;
};
export const TREE_FIELDS = [
  "id",
  "title",
  "version",
  "hasChildren",
  "protection",
  "symbol",
  "lastChange",
] as const;
/** In pixels: with large text the indents would take the room of the titles. */
export const INDENTED = "ml-[12px]";
/** Deeper levels are not indented further, for the same reason. */
export const INDENTED_LEVELS = 4;

export type LevelPart = {
  items: TreePage[];
  /** Cursor of the API for the next part; null at the end. */
  next: string | null;
};
