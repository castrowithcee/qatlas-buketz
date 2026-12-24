import type { ProjectLink } from "@/lib/projects/details";

/** Links as one text, always in the same form, so that two of them can be compared. */
export const linksText = (links: readonly ProjectLink[]) =>
  JSON.stringify(links.map(({ label, url }) => ({ label, url })));

/** Null for what is no list of links. */
export function parseLinks(text: string): ProjectLink[] | null {
  try {
    const links: unknown = JSON.parse(text);
    return Array.isArray(links) &&
      links.every(
        (link) =>
          typeof link?.label === "string" && typeof link?.url === "string",
      )
      ? links.map(({ label, url }) => ({ label, url }))
      : null;
  } catch {
    return null;
  }
}
