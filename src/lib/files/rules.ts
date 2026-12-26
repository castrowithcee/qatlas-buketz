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

/** The lists of files that may not be needed any more, see dispensable.ts. */
export const DISPENSABLE_LISTS = [
  "unused",
  "archived",
  "not_opened",
  "old_versions",
] as const;
export type DispensableList = (typeof DISPENSABLE_LISTS)[number];
/** After which a file that nobody has opened counts as forgotten. */
export const QUIET_DAYS = 180;

/**
 * Why something needs a file: it shows, holds or links to it, a comment on it does, an earlier version
 * that can be brought back does, an import or a guest of a board is about to, or something in the trash
 * does.
 */
export const USE_REASONS = [
  "content",
  "comment",
  "earlier_version",
  "pending",
  "trash",
] as const;
export type UseReason = (typeof USE_REASONS)[number];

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

/** HTML is not detected either. Everything but its name says only that it is some text. */
export const isHtmlName = ({
  name,
  contentType,
}: {
  name: string;
  contentType: string;
}) => contentType === UNKNOWN_CONTENT_TYPE && /\.html?$/i.test(name);

/** The name without its Markdown extension. */
export const withoutMarkdownExtension = (name: string) =>
  name.replace(MARKDOWN_NAME, "");

/** In bytes, how much of a text is shown. */
export const TEXT_PREVIEW_BYTES = 200_000;

/** How many bytes from the start detectContentType wants to see. */
export const SNIFFED_BYTES = 4096;

// Each at the start of the file, read as Latin-1.
const SIGNATURES: readonly [contentType: string, pattern: RegExp][] = [
  ["image/png", /^\x89PNG\r\n\x1a\n[^]{4}IHDR/],
  ["image/jpeg", /^\xff\xd8\xff[\xc0-\xfe]/],
  ["image/gif", /^GIF8[79]a/],
  ["image/webp", /^RIFF[^]{4}WEBPVP8[ LX]/],
  ["application/pdf", /^%PDF-\d/],
  ["video/mp4", /^[^]{4}ftyp(?:isom|iso[2456]|mp4[12]|avc1|dash|M4V )/],
  ["audio/mp4", /^[^]{4}ftypM4[AB] /],
  ["video/webm", /^\x1a\x45\xdf\xa3[^]{0,64}?webm/],
  // Theora names its stream on the first page, everything else in Ogg counts as audio.
  ["video/ogg", /^OggS\0\x02[^]{22,64}?\x80theora/],
  ["audio/ogg", /^OggS\0\x02/],
  ["audio/mpeg", /^(?:ID3[\x02-\x04]\0|\xff[\xf2\xf3\xfb][\x10-\xeb])/],
  ["audio/wav", /^RIFF[^]{4}WAVEfmt /],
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

/** Audio and video that the browser may play in place, each known from its content. */
export const MEDIA_CONTENT_TYPES: ReadonlySet<string> = new Set([
  "video/mp4",
  "video/webm",
  "video/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/ogg",
  "audio/wav",
]);

/**
 * The one range of bytes a Range header asks for (RFC 9110), both ends included. Null when the whole
 * content is to be sent: no header, another unit, several ranges or nonsense.
 */
export function parseRange(
  header: string | null,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const found = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? "");
  if (!found) return null;
  const [, first, last] = found;
  if (first === "") {
    if (last === "") return null;
    const length = Math.min(Number(last), size);
    return length > 0
      ? { start: size - length, end: size - 1 }
      : "unsatisfiable";
  }
  const start = Number(first);
  if (last !== "" && Number(last) < start) return null;
  if (start >= size) return "unsatisfiable";
  return {
    start,
    end: last === "" ? size - 1 : Math.min(Number(last), size - 1),
  };
}

/**
 * The start of a file as text, null when it is none. With isCut the bytes are only the start, and a
 * character cut in two at their end is left out.
 */
export function textStart(bytes: Uint8Array, isCut: boolean): string | null {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, {
      stream: isCut,
    });
  } catch {
    return null;
  }
  return /[\0-\x08\x0e-\x1a\x1c-\x1f]/.test(text) ? null : text;
}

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
 * origin should a browser show it, and shown at all only for harmless images, audio and video.
 */
export function deliveryHeaders(
  file: { name: string; contentType: string },
  inline: boolean,
): Record<string, string> {
  return {
    "Content-Type": file.contentType,
    "Content-Disposition": contentDisposition(
      inline &&
        (INLINE_CONTENT_TYPES.has(file.contentType) ||
          MEDIA_CONTENT_TYPES.has(file.contentType))
        ? "inline"
        : "attachment",
      file.name,
    ),
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy":
      "default-src 'none'; frame-ancestors 'none'; sandbox",
  };
}
