/** Without database access. */
export const IMPORT_STATUSES = [
  "uploaded",
  "previewing",
  "previewed",
  "executing",
  "executed",
  "failed",
] as const;
export type ImportStatus = (typeof IMPORT_STATUSES)[number];

/** What the source names and the mapping gives a counterpart in Qatlas One. */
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

/** What became of a task when the import was executed. */
export const EXECUTION_RESULTS = [
  "created",
  "unchanged",
  "overwritten",
  "trashed",
  "rejected",
] as const;
export type ExecutionResult = (typeof EXECUTION_RESULTS)[number];

/** How a task in Qatlas One compares with the source after the execution. */
export const RECONCILED_OUTCOMES = [
  "complete",
  "different",
  "missing",
  "trashed",
] as const;
export type ReconciledOutcome = (typeof RECONCILED_OUTCOMES)[number];

/** Why the execution did not take over a task or a part of it. */
export const PROBLEM_CODES = [
  "missing_reference",
  "cycle",
  "trashed",
  "invalid_value",
  "incomplete",
  "conflict",
  "forbidden",
  "stale_preview",
] as const;
export type ProblemCode = (typeof PROBLEM_CODES)[number];
export type Problem = {
  code: ProblemCode;
  /** A field of the task, customFields.<field id> or comments. Null for the whole task. */
  field: string | null;
  message: string | null;
  /** Ids in the source. */
  references: string[];
};
