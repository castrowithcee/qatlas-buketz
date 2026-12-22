/** Without database access. The execution adds its own ones, the database knows them already. */
export const IMPORT_STATUSES = [
  "uploaded",
  "previewing",
  "previewed",
  "failed",
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];
