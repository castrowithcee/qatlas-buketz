/** Why no archive can be read, whatever it is. Without database access. */
export const ARCHIVE_ERRORS = [
  "archive_password",
  "archive_damaged",
  "archive_too_large",
  "archive_unreadable",
] as const;
export type ArchiveError = (typeof ARCHIVE_ERRORS)[number];
