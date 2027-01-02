/** What an entry may look like. Without database access, so client components can use it too. */

export const CATALOGS = [
  "statuses",
  "task-types",
  "labels",
  "project-statuses",
] as const;
export type Catalog = (typeof CATALOGS)[number];

/** The catalogs whose entries are in lists, of which every project uses one. */
export const LISTED_CATALOGS = [
  "statuses",
  "task-types",
] as const satisfies Catalog[];
export type ListedCatalog = (typeof LISTED_CATALOGS)[number];

export const STATUS_CATEGORIES = ["open", "done", "discarded"] as const;
export type StatusCategory = (typeof STATUS_CATEGORIES)[number];

export type StatusMark = "open" | "active" | "review" | "done" | "discarded";

/**
 * The sign of a status. The catalog only knows open, done and discarded, so the stages of the open
 * ones follow their order in the list of the status: the first is open, the last of three or more is
 * in review, the others are in progress. Only active statuses make up the stages; an inactive one is
 * in progress. Statuses without a listId count as one list.
 */
export function statusMark(
  statuses: readonly {
    id: string;
    listId?: string;
    active?: boolean;
    category?: string | null;
  }[],
  id: string,
  category: StatusCategory,
): StatusMark {
  if (category !== "open") return category;
  const list = statuses.find((status) => status.id === id)?.listId;
  const open = statuses.filter(
    (status) =>
      status.category === "open" &&
      status.active !== false &&
      status.listId === list,
  );
  const at = open.findIndex((status) => status.id === id);
  if (at === 0) return "open";
  return at >= 2 && at === open.length - 1 ? "review" : "active";
}

/**
 * What a status of this category can become in a list with these active entries: one of the same category, so that it
 * stays certain whether a task is done. Only a list without a discarded one takes such a task as done.
 */
export function statusTargets<
  S extends { category?: StatusCategory; isDefaultDone?: boolean },
>(entries: readonly S[], category: StatusCategory | undefined): S[] {
  const same = entries.filter((entry) => entry.category === category);
  return same.length === 0 && category === "discarded"
    ? entries.filter(({ isDefaultDone }) => isDefaultDone)
    : same;
}

/** Why an entry of another list is refused, with those that can be chosen. Says nothing about whose the list is. */
export const notInList = (
  field: "status" | "type",
  choices: readonly { id: string; name: string }[],
): string =>
  `Not in the list of ${field === "status" ? "statuses" : "task types"} that applies here. ${
    choices.length > 0
      ? `Choose one of: ${choices.map(({ id, name }) => `${name} (${id})`).join(", ")}.`
      : "It has no active entry."
  }`;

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
