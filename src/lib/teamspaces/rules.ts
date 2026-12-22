/** What a teamspace may look like. Without database access, so client components can use it too. */

export const TEAMSPACE_NAME_MAX_LENGTH = 100;
export const TEAMSPACE_DESCRIPTION_MAX_LENGTH = 2000;

/** Trimmed name in one line; null when empty, too long or with characters no name has. */
export function normalizeTeamspaceName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  return name !== "" &&
    name.length <= TEAMSPACE_NAME_MAX_LENGTH &&
    name.isWellFormed() &&
    !/\p{Cc}/u.test(name)
    ? name
    : null;
}

/** Trimmed plain text, may be empty and have several lines; null when too long or not storable. */
export function normalizeTeamspaceDescription(input: string): string | null {
  const text = input.trim();
  return text.length <= TEAMSPACE_DESCRIPTION_MAX_LENGTH &&
    text.isWellFormed() &&
    !text.includes("\0")
    ? text
    : null;
}
