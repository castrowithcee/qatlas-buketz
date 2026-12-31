/** Without database access. */

export const PAGE_IMPORT_STATUSES = [
  "uploading",
  "reading",
  "read",
  "previewing",
  "previewed",
  "executing",
  "executed",
  "failed",
] as const;
export type PageImportStatus = (typeof PAGE_IMPORT_STATUSES)[number];

/** Why an upload could not be read, its preview not be made or its execution not go on. */
export const PAGE_IMPORT_ERRORS = [
  "archive_password",
  "archive_damaged",
  "archive_too_large",
  "archive_unreadable",
  /** Those of an archive of pages (src/lib/export/page-format.ts). */
  "archive_newer",
  "archive_invalid",
  "archive_entries",
  "unsafe_path",
  "too_many_entries",
  "no_markdown",
  "content_missing",
  "parent_missing",
  "no_page_type",
  "place_archived",
  "storage_limit_reached",
  "internal",
] as const;
export type PageImportError = (typeof PAGE_IMPORT_ERRORS)[number];

/** What an import holds, told by its content. */
export const PAGE_IMPORT_FORMATS = ["markdown", "qatlas-one-page"] as const;
export type PageImportFormat = (typeof PAGE_IMPORT_FORMATS)[number];

/** original: a Markdown file that also becomes a file as it is. */
export const PAGE_IMPORT_KINDS = ["page", "file", "original"] as const;
export type PageImportKind = (typeof PAGE_IMPORT_KINDS)[number];

/** What can differ between a page or file in Qatlas One and the source. */
export const PAGE_IMPORT_CHANGES = [
  "title",
  "labels",
  /** Deprecated: only in previews and results from before pages had labels. */
  "type",
  "parent",
  "content",
  "customFields",
] as const;
export type PageImportChange = (typeof PAGE_IMPORT_CHANGES)[number];

/**
 * What became of a page or file when the import was executed. filled: an earlier import was
 * interrupted before the page got its content.
 */
export const PAGE_EXECUTION_RESULTS = [
  "created",
  "filled",
  "unchanged",
  "overwritten",
  "trashed",
  "rejected",
] as const;
export type PageExecutionResult = (typeof PAGE_EXECUTION_RESULTS)[number];

/** Why the execution did not take over a page or file, or a part of it. */
export const PAGE_PROBLEM_CODES = [
  "content_error",
  "content_missing",
  "parent_trashed",
  "parent_missing",
  "cycle",
  "invalid_type",
  "invalid_value",
  "invalid_title",
  "trashed",
  "conflict",
  "restricted",
  "locked",
  "forbidden",
  "unavailable",
  "stale_preview",
] as const;
export type PageProblemCode = (typeof PAGE_PROBLEM_CODES)[number];
export type PageProblem = {
  code: PageProblemCode;
  /** The part that it concerns, null for the whole page or file. */
  field: PageImportChange | null;
};

/** Uploaded one by one. More belong in an archive. */
export const MAX_IMPORT_FILES = 500;
/** Of the files uploaded one by one together, as much as an archive may hold. */
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;
/** Pages, folders included, and files. */
export const MAX_IMPORT_ITEMS = 10_000;
export const SOURCE_MAX_LENGTH = 200;
/** Of a type as the source names it. A longer one counts as none. */
export const TYPE_MAX_LENGTH = 200;
export const isTypeName = (type: string): boolean =>
  type !== "" &&
  type.length <= TYPE_MAX_LENGTH &&
  type.isWellFormed() &&
  !/\p{Cc}/u.test(type);

const MAX_SOURCE_LABELS = 100;
/** The names of labels that a source gives a page, each once, without those that no label can have. */
export const sourceLabelNames = (names: readonly string[]): string[] =>
  [...new Set(names.map((name) => name.trim()).filter(isTypeName))].slice(
    0,
    MAX_SOURCE_LABELS,
  );
/** Links without a target and notes that are kept per page, and duplicates per import. */
export const MAX_KEPT_FINDINGS = 100;
