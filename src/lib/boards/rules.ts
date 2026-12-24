/** What a board may be called. Without database access, so client components can use it too. */

export const BOARD_NAME_MAX_LENGTH = 200;

/** Trimmed name in one line; null when empty, too long or with characters no name has. */
export function normalizeBoardName(input: string): string | null {
  const name = input.trim().replace(/\s+/g, " ");
  return name !== "" &&
    name.length <= BOARD_NAME_MAX_LENGTH &&
    name.isWellFormed() &&
    !/\p{Cc}/u.test(name)
    ? name
    : null;
}
