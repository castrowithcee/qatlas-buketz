/** What a template may be. Without database access, so that client components and the API contract can use it too. */

export const TEMPLATE_KINDS = ["page", "board"] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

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
