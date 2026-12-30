/** Without database access. */
import { ARCHIVE_ERRORS } from "../archive-rules";

export { MAX_FIELD_OPTIONS } from "@/lib/bases/rules";

export const BASE_IMPORT_FORMATS = ["qatlas-one-base", "csv"] as const;
export type BaseImportFormat = (typeof BASE_IMPORT_FORMATS)[number];

export const BASE_IMPORT_STATUSES = [
  "uploading",
  "reading",
  "analyzed",
  "read",
  "previewing",
  "previewed",
  "executing",
  "executed",
  "failed",
] as const;
export type BaseImportStatus = (typeof BASE_IMPORT_STATUSES)[number];

/** Why an upload could not be read, its preview not be made or its execution not go on. */
export const BASE_IMPORT_ERRORS = [
  "invalid_json",
  "invalid_format",
  "format_newer",
  "invalid_csv",
  "too_large",
  /** Those of a ZIP. */
  ...ARCHIVE_ERRORS,
  "archive_entries",
  "unsafe_path",
  "content_missing",
  "base_archived",
  "base_locked",
  "base_restricted",
  "storage_limit_reached",
  "internal",
] as const;
export type BaseImportError = (typeof BASE_IMPORT_ERRORS)[number];

/**
 * Of the uploaded file. The worker holds its bytes, but parses one entry after the other: 20,000
 * entries of 40 fields with ids as Qatlas One has them are 41 MiB, and reading them takes about 100 MB
 * beside the bytes, just as a file that is made to take more.
 */
export const MAX_BASE_FILE_BYTES = 64 * 1024 * 1024;
/** Of what is parsed at once: the tables with their fields, options, persons and files. */
export const MAX_STRUCTURE_BYTES = 8 * 1024 * 1024;
/** Of one entry. */
export const MAX_ENTRY_BYTES = 1024 * 1024;
/** Of all tables together. Of each only its id stays in memory while the file is read. */
export const MAX_BASE_ENTRIES = 50_000;
/** Of all entries together. A link that both ends name counts twice. */
export const MAX_BASE_LINKS = 200_000;
export const MAX_BASE_TABLES = 100;
export const MAX_TABLE_FIELDS = 200;
export const MAX_BASE_PERSONS = 5_000;
/** Those behind them come as text: each is checked against all fields that it can reach. */
export const MAX_BASE_FORMULAS = 1_000;
/** Of all of them together. Those behind come as text, too. All are read again for each part of the structure. */
export const MAX_FORMULA_CHARACTERS = 250_000;
export const MAX_TABLE_VIEWS = 100;
export const MAX_BASE_FILES = 50_000;
export const MAX_BASE_FOLDERS = 5_000;
/** Listed for one entry. A value of a list can make one each, which adds up to more than a result can hold. */
export const MAX_ENTRY_EXCEPTIONS = 100;

export const BASE_MAPPING_KINDS = [
  "table",
  "field",
  "option",
  "person",
] as const;
export type BaseMappingKind = (typeof BASE_MAPPING_KINDS)[number];
export const BASE_MAPPING_ACTIONS = ["new", "existing", "skip"] as const;
export type BaseMappingAction = (typeof BASE_MAPPING_ACTIONS)[number];
/** What an entry of the mapping goes by. */
export const BASE_MAPPING_REASONS = [
  "decision",
  "origin",
  "name",
  "other_side",
  "none",
] as const;
export type BaseMappingReason = (typeof BASE_MAPPING_REASONS)[number];

/** What a table or field of the source loses or becomes. */
export const BASE_NOTICES = [
  "formula",
  /** A formula is there already and another one. It stays as it is. */
  "formula_changed",
  "unknown_type",
  "computed_type",
  "files",
  "outside_link",
  "lookup_as_text",
  "target_left_out",
  "other_side_apart",
  "text_shortened",
  "name_field_added",
] as const;
export type BaseNotice = (typeof BASE_NOTICES)[number];

/** skipped: its table is left out, or somebody deleted it and it is in the trash. invalid: it cannot come at all. */
export const BASE_PREVIEW_OUTCOMES = [
  "new",
  "same",
  "different",
  "invalid",
  "skipped",
] as const;
export type BasePreviewOutcome = (typeof BASE_PREVIEW_OUTCOMES)[number];

/**
 * Why an archive does not bring the content of a file along. missing_file: it has none. damaged_file: it has
 * another one than it says. large_file: it is larger than what this instance takes.
 */
export const BASE_FILE_GAPS = [
  "missing_file",
  "damaged_file",
  "large_file",
] as const;
export type BaseFileGap = (typeof BASE_FILE_GAPS)[number];
/** unavailable_file: an earlier import made it, but the account does not see it now. Why is not told. */
const BASE_FILE_LOSSES = [...BASE_FILE_GAPS, "unavailable_file"] as const;
/** Where a file of the source stands. different: the content in the base is another one. */
export const BASE_FILE_STATES = [
  "new",
  "same",
  "different",
  ...BASE_FILE_LOSSES,
] as const;
export type BaseFileState = (typeof BASE_FILE_STATES)[number];

/** Why a value of an entry, or the entry itself, does not come. */
export const BASE_EXCEPTIONS = [
  "invalid_value",
  "not_mapped",
  "unknown_option",
  "unknown_person",
  "unknown_file",
  ...BASE_FILE_LOSSES,
  "too_many_files",
  "inactive_option",
  "missing_link",
  "too_many_links",
  "link_taken",
  "outside_link",
  "hidden",
  "required",
  /** Only after the execution: a formula results in something else than in the source. */
  "other_result",
  /** The whole entry: an import neither brings back what somebody deleted nor adds it again. */
  "in_trash",
  /** Behind MAX_ENTRY_EXCEPTIONS, value: how many are not listed. */
  "more_exceptions",
] as const;
export type BaseException = (typeof BASE_EXCEPTIONS)[number];

/** What became of an entry when the import was executed. */
export const BASE_EXECUTION_RESULTS = [
  "created",
  "unchanged",
  "overwritten",
  "rejected",
  "skipped",
] as const;
export type BaseExecutionResult = (typeof BASE_EXECUTION_RESULTS)[number];

/** Why the execution did not write an entry or a part of it. */
export const BASE_PROBLEM_CODES = [
  "forbidden",
  "conflict",
  "stale_preview",
  "not_created",
  "required",
  "invalid_value",
  "missing_link",
  "link_taken",
  "missing_file",
  "too_many_files",
  "in_trash",
] as const;
export type BaseProblemCode = (typeof BASE_PROBLEM_CODES)[number];

/** How an entry of the base compares with the source after the execution. */
export const BASE_RECONCILED_OUTCOMES = [
  "complete",
  "different",
  "missing",
  "skipped",
] as const;
export type BaseReconciledOutcome = (typeof BASE_RECONCILED_OUTCOMES)[number];

/** What an added table, field or option lacks after the execution. */
export const BASE_STRUCTURE_GAPS = [
  "missing",
  "not_required",
  "no_default",
  "still_active",
] as const;
export type BaseStructureGap = (typeof BASE_STRUCTURE_GAPS)[number];

export const SOURCE_MAX_LENGTH = 200;
