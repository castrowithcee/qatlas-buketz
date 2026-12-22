/** Without database access. The execution adds its own ones, the database knows them already. */
export const IMPORT_STATUSES = [
  "uploaded",
  "previewing",
  "previewed",
  "failed",
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** What the source names and the mapping gives a counterpart in Buketz. */
export const MAPPING_KINDS = [
  "status",
  "type",
  "label",
  "field",
  "option",
  "person",
] as const;
export type MappingKind = (typeof MAPPING_KINDS)[number];

export const PREVIEW_OUTCOMES = [
  "new",
  "same",
  "different",
  "trashed",
  "invalid",
] as const;
export type PreviewOutcome = (typeof PREVIEW_OUTCOMES)[number];

/** Why a value of the source cannot be mapped. */
export const UNMAPPED_REASONS = [
  "not_mapped",
  "invalid_value",
  "trashed",
] as const;
