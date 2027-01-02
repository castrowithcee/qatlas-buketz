/** What an entry may look like. Without database access, so client components can use it too. */

export const CATALOGS = [
  "statuses",
  "task-types",
  "labels",
  "project-statuses",
] as const;
export type Catalog = (typeof CATALOGS)[number];

export const STATUS_CATEGORIES = ["open", "done", "discarded"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export type StatusMark = "open" | "active" | "review" | "done" | "discarded";

/**
 * The sign of a status. The catalog only knows open, done and discarded, so the stages of the open
 * ones follow their order: the first is open, the last of three or more is in review, the others
 * are in progress. Only active statuses make up the stages; an inactive one is in progress.
 */
export function statusMark(
  statuses: readonly {
    id: string;
    active?: boolean;
    category?: string | null;
  }[],
  id: string,
  category: StatusCategory,
): StatusMark {
  if (category !== "open") return category;
  const open = statuses.filter(
    (status) => status.category === "open" && status.active !== false,
  );
  const at = open.findIndex((status) => status.id === id);
  if (at === 0) return "open";
  return at >= 2 && at === open.length - 1 ? "review" : "active";
}

/** Names, not values: how a color looks is up to the theme. */
export const COLORS = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
  "pink",
] as const;
export type Color = (typeof COLORS)[number];

/** The color of the entry at this place in a list that got none: in turn all but the first, which is the one without any. */
export const rotatingColor = (at: number): Color =>
  COLORS[1 + (at % (COLORS.length - 1))]!;

/** The catalogs whose entries carry a color. */
export const hasColor = (
  catalog: Catalog,
): catalog is "statuses" | "labels" | "project-statuses" =>
  catalog === "statuses" ||
  catalog === "labels" ||
  catalog === "project-statuses";

export const ENTRY_NAME_MAX_LENGTH = 100;

/** Trimmed name with inner whitespace collapsed; null when empty or too long. */
export function normalizeEntryName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > ENTRY_NAME_MAX_LENGTH) return null;
  return name;
}
