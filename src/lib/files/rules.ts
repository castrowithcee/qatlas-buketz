/** What a file or folder may be called, what it is and how it is delivered. Without database access. */

export const FILE_NAME_MAX_LENGTH = 255;

// Controls, line separators and the marks that reverse text, which can disguise an extension.
const FORBIDDEN_IN_NAME = /[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069/\\]/u;

/** Folders inside each other, the outermost counts as one. */
export const FOLDER_MAX_DEPTH = 20;
/** Files and folders that one move names. */
export const FILE_MOVE_MAX_ITEMS = 100;
/** Files and folders that go to another place at once, with everything in the folders. */
export const FILE_MOVE_MAX_TOTAL = 2_000;
/** Up to here a list counts what is in a folder, so that a full one does not slow it down. */
export const FOLDER_COUNTED_ENTRIES = 100;

/** The trimmed name, null when it cannot be one. It is only shown, never part of a path. */
export function normalizeFileName(input: string): string | null {
  const name = input.trim().normalize("NFC");
  return name !== "" &&
    name !== "." &&
    name !== ".." &&
    name.length <= FILE_NAME_MAX_LENGTH &&
    name.isWellFormed() &&
    !FORBIDDEN_IN_NAME.test(name)
    ? name
    : null;
}

export const UNKNOWN_CONTENT_TYPE = "application/octet-stream";

/** In bytes, the largest Markdown file that becomes a page. */
export const MARKDOWN_FILE_MAX_BYTES = 1_000_000;
const MARKDOWN_NAME = /\.(?:md|markdown)$/i;

/** Markdown is not detected from content: a file that is no other known type, by its name. */
export const isMarkdownName = ({
  name,
  contentType,
}: {
  name: string;
  contentType: string;
}) => contentType === UNKNOWN_CONTENT_TYPE && MARKDOWN_NAME.test(name);

/** The name without its Markdown extension. */
export const withoutMarkdownExtension = (name: string) =>
  name.replace(MARKDOWN_NAME, "");
/** How many bytes from the start detectContentType wants to see. */
export const SNIFFED_BYTES = 4096;

// Each at the start of the file, read as Latin-1.
const SIGNATURES: readonly [contentType: string, pattern: RegExp][] = [
  ["image/png", /^\x89PNG\r\n\x1a\n[^]{4}IHDR/],
  ["image/jpeg", /^\xff\xd8\xff[\xc0-\xfe]/],
  ["image/gif", /^GIF8[79]a/],
  ["image/webp", /^RIFF[^]{4}WEBPVP8[ LX]/],
  ["application/pdf", /^%PDF-\d/],
];
const MARKUP = /<(?:!doctype|html|head|body|script|svg|iframe)/i;

/**
 * The type by the content alone, never by what the client or the name says. What is not clearly one
 * of the known types, or also holds markup, is only bytes.
 */
export function detectContentType(start: Uint8Array): string {
  const text = Buffer.from(start).toString("latin1");
  const found = SIGNATURES.find(([, pattern]) => pattern.test(text));
  return found && !MARKUP.test(text) ? found[0] : UNKNOWN_CONTENT_TYPE;
}

// PDF is missing on purpose: it can carry scripts, and the sandbox below keeps viewers from showing it.
export const INLINE_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

/** The value of Content-Disposition (RFC 6266), with the name in ASCII and as RFC 8187 extended value. */
export function contentDisposition(
  type: "attachment" | "inline",
  name: string,
): string {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * The headers that deliver content nobody trusts: no guessing of another type, no script and no
 * origin should a browser show it, and shown at all only for harmless images.
 */
export function deliveryHeaders(
  file: { name: string; contentType: string },
  inline: boolean,
): Record<string, string> {
  return {
    "Content-Type": file.contentType,
    "Content-Disposition": contentDisposition(
      inline && INLINE_CONTENT_TYPES.has(file.contentType)
        ? "inline"
        : "attachment",
      file.name,
    ),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; frame-ancestors 'none'; sandbox",
  };
}
