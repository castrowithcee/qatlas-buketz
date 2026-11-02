export const PRODUCT_NAME = "Buketz";

/** Placeholder domain operation; real project operations arrive with the domain model. */
export function normalizeProjectName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}
