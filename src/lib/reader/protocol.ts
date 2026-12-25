/** What the reader service and its client agree on. No reading library may be imported here. */
import { z } from "zod";

/** Characters of text kept per file. */
export const MAX_TEXT_CHARS = 1_000_000;
export const MAX_ARCHIVE_ENTRIES = 10_000;
/** Matches the default of STORAGE_MAX_FILE_BYTES. */
export const MAX_INPUT_BYTES = 100 * 1024 * 1024;
/** Of one entry of an archive, and of the entries of one request together. */
export const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_ENTRIES_PER_REQUEST = 1_000;
/** Of the entries of an archive as JSON. */
export const MAX_LIST_BYTES = 32 * 1024 * 1024;
export const DEFAULT_READER_URL = "http://reader:3000";

export const UNREADABLE_REASONS = [
  "password",
  "damaged",
  "too-large",
  "timeout",
  "unsupported",
  "crashed",
] as const;
export type UnreadableReason = (typeof UNREADABLE_REASONS)[number];

/** Only for text, markdown and HTML; every other format is recognised by its content. */
export const HINTS = ["html", "markdown", "text"] as const;
export type Hint = (typeof HINTS)[number];

export function hintFromName(name: string): Hint | undefined {
  if (/\.x?html?$/i.test(name)) return "html";
  if (/\.(md|markdown)$/i.test(name)) return "markdown";
  return /\.(txt|csv|log)$/i.test(name) ? "text" : undefined;
}

export const unreadableSchema = z.object({
  status: z.literal("unreadable"),
  reason: z.enum(UNREADABLE_REASONS),
});

export const textOutcomeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("text"),
    text: z.string().max(MAX_TEXT_CHARS),
    truncated: z.boolean(),
    // Where pages, slides or sheets begin, counted in characters from 1, and what each is (page:3).
    sections: z
      .object({
        starts: z.array(z.int().positive()),
        ids: z.array(z.string().max(30)),
      })
      .optional(),
  }),
  z.object({ status: z.literal("empty") }),
  unreadableSchema,
]);
export type TextOutcome = z.infer<typeof textOutcomeSchema>;

export const listOutcomeSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("entries"),
    // The path is nothing but text: never use it in a file system.
    entries: z
      .array(
        z.object({
          path: z.string(),
          size: z.number().int().nonnegative(),
          directory: z.boolean(),
          encrypted: z.boolean(),
          // Only of a symbolic link: its content is a path.
          link: z.literal(true).optional(),
        }),
      )
      .max(MAX_ARCHIVE_ENTRIES),
  }),
  unreadableSchema,
]);
export type ListOutcome = z.infer<typeof listOutcomeSchema>;

/** Drops what PostgreSQL text cannot hold (NUL, lone surrogates) and other control characters. */
export function cleanText(text: string): string {
  return text.replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]|\p{Surrogate}/gu,
    "",
  );
}
