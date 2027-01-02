/** What a template may be. Without database access, so that client components and the API contract can use it too. */

export const PLACE_TEMPLATE_KINDS = ["project", "teamspace", "base"] as const;
export type PlaceTemplateKind = (typeof PLACE_TEMPLATE_KINDS)[number];
export const TEMPLATE_KINDS = [
  "page",
  "board",
  ...PLACE_TEMPLATE_KINDS,
] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export const isPlaceTemplate = (kind: string): kind is PlaceTemplateKind =>
  (PLACE_TEMPLATE_KINDS as readonly string[]).includes(kind);

/** What can be left out when a project or teamspace is saved. A teamspace has no tasks. */
export const TEMPLATE_PARTS = ["tasks", "pages", "boards", "files"] as const;
export type TemplatePart = (typeof TEMPLATE_PARTS)[number];

export const TEMPLATE_MAX_TASKS = 2_000;
export const TEMPLATE_MAX_BOARDS = 200;
/** Of a base, in all of its tables. */
export const TEMPLATE_MAX_FIELDS = 1_000;
export const TEMPLATE_MAX_APPS = 100;
/** Of a table of a base. */
export const TEMPLATE_MAX_ENTRIES = 5_000;
/** Of all entries of a base together, without their files. Nothing of a request or the worker holds more at once. */
export const TEMPLATE_ENTRIES_MAX_BYTES = 64 * 1024 * 1024;

/** Why a project, a teamspace or a base that the worker was to make of a template is not there. */
export const TEMPLATE_USE_FAILURES = [
  /** The template, or the workspace for the account. */
  "not_found",
  "forbidden",
  "unreadable",
  "too_much_to_copy",
  "copy_failed",
  "storage_limit_reached",
  "internal",
] as const;
export type TemplateUseFailure = (typeof TEMPLATE_USE_FAILURES)[number];

/**
 * What did not come along, by its name. A rule without one is told by its trigger and its action, any other workflow
 * without one by an empty name. workflow_draft: only what of it was not published yet. field_as_text: a field of
 * a base that came as an empty text, because the account may not have what it links to or reads. That and a view of a
 * base are told with their table, a page of an app with that one, and a block with both and its type.
 */
export const OMITTED_KINDS = [
  "status",
  "label",
  "task_type",
  "field",
  "option",
  "view",
  "rule",
  "workflow",
  "workflow_draft",
  "instructions",
  "field_as_text",
  "app",
  "app_page",
  "app_block",
] as const;
export type Omitted = { kind: (typeof OMITTED_KINDS)[number]; name: string };

export const TEMPLATE_NAME_MAX_LENGTH = 200;
export const TEMPLATE_DESCRIPTION_MAX_LENGTH = 500;

/** Trimmed text in one line; null with characters that no name has. */
function inOneLine(input: string, most: number): string | null {
  const text = input.trim().replace(/\s+/g, " ");
  return text.length <= most && text.isWellFormed() && !/\p{Cc}/u.test(text)
    ? text
    : null;
}

/** Null when empty as well. */
export const normalizeTemplateName = (input: string): string | null =>
  inOneLine(input, TEMPLATE_NAME_MAX_LENGTH) || null;

export const normalizeTemplateDescription = (input: string): string | null =>
  inOneLine(input, TEMPLATE_DESCRIPTION_MAX_LENGTH);
