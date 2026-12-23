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

/** Why an upload could not be read, or its preview not be made. */
export const PAGE_IMPORT_ERRORS = [
  "archive_password",
  "archive_damaged",
  "archive_too_large",
  "archive_unreadable",
  "unsafe_path",
  "too_many_entries",
  "no_markdown",
  "content_missing",
  "parent_missing",
  "no_page_type",
  "internal",
] as const;
export type PageImportError = (typeof PAGE_IMPORT_ERRORS)[number];

/** original: a Markdown file that also becomes a file as it is. */
export const PAGE_IMPORT_KINDS = ["page", "file", "original"] as const;
export type PageImportKind = (typeof PAGE_IMPORT_KINDS)[number];

/** What can differ between a page or file in Buketz and the source. */
export const PAGE_IMPORT_CHANGES = [
  "title",
  "type",
  "parent",
  "content",
] as const;
export type PageImportChange = (typeof PAGE_IMPORT_CHANGES)[number];

/** Uploaded one by one. More belong in an archive. */
export const MAX_IMPORT_FILES = 500;
/** Of the files uploaded one by one together, as much as an archive may hold. */
export const MAX_IMPORT_BYTES = 200 * 1024 * 1024;
/** Pages, folders included, and files. */
export const MAX_IMPORT_ITEMS = 10_000;
export const SOURCE_MAX_LENGTH = 200;
/** Of a type as the source names it. A longer one counts as none. */
export const TYPE_MAX_LENGTH = 200;
/** Links without a target and notes that are kept per page, and duplicates per import. */
export const MAX_KEPT_FINDINGS = 100;
