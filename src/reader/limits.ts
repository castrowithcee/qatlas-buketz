import {
  MAX_ARCHIVE_ENTRIES,
  MAX_ENTRY_BYTES,
  MAX_INPUT_BYTES,
  MAX_TEXT_CHARS,
  type UnreadableReason,
} from "@/lib/reader/protocol";

export type Limits = {
  inputBytes: number;
  textChars: number;
  entries: number;
  /** Actually inflated bytes per file, counted while inflating. */
  inflatedBytes: number;
  /** One XML part, or the entries of one request. */
  partBytes: number;
};

export const DEFAULT_LIMITS: Limits = {
  inputBytes: MAX_INPUT_BYTES,
  textChars: MAX_TEXT_CHARS,
  entries: MAX_ARCHIVE_ENTRIES,
  inflatedBytes: 200 * 1024 * 1024,
  partBytes: MAX_ENTRY_BYTES,
};

export class Unreadable extends Error {
  constructor(readonly reason: UnreadableReason) {
    super(reason);
  }
}
