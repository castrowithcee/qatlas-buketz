/** What a document may look like. Without database access, so client components can use it too. */

export const DOCUMENT_TITLE_MAX_LENGTH = 200;
/** In bytes as UTF-8. */
export const CONTENT_MAX_BYTES = 1_000_000;

/** Trimmed title in one line; null when empty, too long or with characters no title has. */
export function normalizeDocumentTitle(input: string): string | null {
  const title = input.trim().replace(/\s+/g, " ");
  return title !== "" &&
    title.length <= DOCUMENT_TITLE_MAX_LENGTH &&
    title.isWellFormed() &&
    !/\p{Cc}/u.test(title)
    ? title
    : null;
}

export function checkContent(
  content: string,
): "ok" | "too_large" | "not_storable" {
  // PostgreSQL stores neither of them.
  if (content.includes("\0") || !content.isWellFormed()) return "not_storable";
  return new TextEncoder().encode(content).length > CONTENT_MAX_BYTES
    ? "too_large"
    : "ok";
}

/** The document as one Markdown text. */
export function toMarkdown(document: { title: string; content: string }) {
  return `# ${document.title}\n\n${document.content}`;
}
