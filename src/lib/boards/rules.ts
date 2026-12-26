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

/** Why a version was made. */
export const BOARD_SAVE_REASONS = [
  /** The board rested for five minutes, or its first unsaved change was half an hour ago. */
  "automatic",
  /** Somebody asked for it and gave it a name. */
  "requested",
  /** What others had changed when an agent was about to write. */
  "before_agent",
  /** What an agent has written. */
  "agent",
  /** The board when a guest was about to draw for the first time. */
  "before_guest",
  "before_restore",
  "before_replace",
] as const;
export type BoardSaveReason = (typeof BOARD_SAVE_REASONS)[number];
