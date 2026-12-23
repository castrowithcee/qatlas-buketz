/** A part of a level of the page tree, as the server and the API hand it over. */

/** The most the API gives at once. */
export const PAGES_PER_PART = 100;

export type TreePage = { id: string; title: string; hasChildren: boolean };
export type LevelPart = {
  items: TreePage[];
  /** Cursor of the API for the next part; null at the end. */
  next: string | null;
};
