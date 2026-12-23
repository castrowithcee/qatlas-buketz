/** What a project says about itself. Without database access, so client components can use it too. */

import { COLORS, type Color } from "@/lib/catalogs/rules";
import { isCalendarDate } from "@/lib/fields/value";
import { DESCRIPTION_MAX_LENGTH } from "@/lib/tasks/rules";

export const PROJECT_DESCRIPTION_MAX_LENGTH = DESCRIPTION_MAX_LENGTH;
export const PROJECT_LINKS_MAX = 20;
export const PROJECT_LINK_LABEL_MAX_LENGTH = 100;
export const PROJECT_LINK_URL_MAX_LENGTH = 2000;

export type ProjectLink = { label: string; url: string };

export type ProjectDetails = {
  /** An entry of the project statuses of the workspace, an inactive one stays. */
  statusId: string | null;
  leadId: string | null;
  /** Calendar dates, YYYY-MM-DD. */
  startDate: string | null;
  targetDate: string | null;
  color: Color | null;
  /** Markdown. */
  description: string;
  webLinks: ProjectLink[];
};

export type ProjectDetailsChange = Partial<ProjectDetails>;

export type ProjectDetail = keyof ProjectDetails;

/** A web address, http or https only. */
function isWebAddress(url: string): boolean {
  if (!/^https?:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(url)) return false;
  return URL.canParse(url);
}

/** Trimmed links; null when there are too many or one has no label or no web address. */
export function normalizeLinks(
  links: readonly ProjectLink[],
): ProjectLink[] | null {
  if (links.length > PROJECT_LINKS_MAX) return null;
  const result = links.map(({ label, url }) => ({
    label: label.trim().replace(/\s+/g, " "),
    url: url.trim(),
  }));
  return result.every(
    ({ label, url }) =>
      label !== "" &&
      label.length <= PROJECT_LINK_LABEL_MAX_LENGTH &&
      !label.includes("\0") &&
      url.length <= PROJECT_LINK_URL_MAX_LENGTH &&
      isWebAddress(url),
  )
    ? result
    : null;
}

/**
 * The change with trimmed links, or the field that is not acceptable on its own. Whether the status
 * and the lead exist, and whether the dates fit the other one, is for the operation to judge.
 */
export function checkDetails(
  change: ProjectDetailsChange,
): { change: ProjectDetailsChange } | { invalid: ProjectDetail } {
  for (const key of ["startDate", "targetDate"] as const) {
    const date = change[key];
    if (typeof date === "string" && !isCalendarDate(date))
      return { invalid: key };
  }
  if (change.color && !COLORS.includes(change.color))
    return { invalid: "color" };
  const { description } = change;
  if (
    description !== undefined &&
    (description.length > PROJECT_DESCRIPTION_MAX_LENGTH ||
      description.includes("\0"))
  ) {
    return { invalid: "description" };
  }
  if (change.webLinks === undefined) return { change };
  const links = normalizeLinks(change.webLinks);
  return links
    ? { change: { ...change, webLinks: links } }
    : { invalid: "webLinks" };
}
