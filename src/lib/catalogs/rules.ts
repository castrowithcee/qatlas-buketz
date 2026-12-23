/** What an entry may look like. Without database access, so client components can use it too. */

export const CATALOGS = [
  "statuses",
  "task-types",
  "labels",
  "page-types",
  "project-statuses",
] as const;
export type Catalog = (typeof CATALOGS)[number];

export const STATUS_CATEGORIES = ["open", "done", "discarded"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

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

/** The catalogs whose entries carry a color. */
export const hasColor = (
  catalog: Catalog,
): catalog is "labels" | "project-statuses" =>
  catalog === "labels" || catalog === "project-statuses";

export const ENTRY_NAME_MAX_LENGTH = 100;

/** Trimmed name with inner whitespace collapsed; null when empty or too long. */
export function normalizeEntryName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  if (name === "" || name.length > ENTRY_NAME_MAX_LENGTH) return null;
  return name;
}
