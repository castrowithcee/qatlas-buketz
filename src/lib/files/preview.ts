import type { Actor } from "@/lib/auth/actor";
import { StorageNotFoundError } from "@/lib/storage";
import { findMissing, type HtmlMissing } from "./html";
import { readHtmlPreviewUrl } from "./html-preview-url";
import { getDownload } from "./index";
import {
  isHtmlName,
  TEXT_PREVIEW_BYTES,
  textStart,
  UNKNOWN_CONTENT_TYPE,
} from "./rules";

// shortcut: of an HTML file with a script behind this nothing is said; look further once one turns up.
const HTML_LOOKED_AT_BYTES = 5_000_000;

export type TextPreview = {
  text: string;
  isCut: boolean;
  /** Of an HTML file. */
  missing?: HtmlMissing;
  /** Whether it can run with its scripts, see html-run.ts. */
  canRun?: boolean;
};

/**
 * The start of the version that the actor would download, read without the rest. Null when it does
 * not see the file, the file is blocked, or its content is missing or no text.
 */
export async function getTextPreview(
  actor: Actor,
  fileId: string,
): Promise<TextPreview | null> {
  const download = await getDownload(actor, fileId);
  if (download.status !== "ok") return null;
  const { contentType, size, open } = download.file;
  if (contentType !== UNKNOWN_CONTENT_TYPE) return null;
  if (size === 0) return { text: "", isCut: false };
  const isCut = size > TEXT_PREVIEW_BYTES;
  const isHtml = isHtmlName(download.file);
  try {
    const content = await open({
      start: 0,
      end:
        Math.min(size, isHtml ? HTML_LOOKED_AT_BYTES : TEXT_PREVIEW_BYTES) - 1,
    });
    const bytes = Buffer.concat(await content.toArray());
    const text = textStart(bytes.subarray(0, TEXT_PREVIEW_BYTES), isCut);
    if (text === null) return null;
    return {
      text,
      isCut,
      ...(isHtml && {
        missing: findMissing(bytes.toString("utf8")),
        canRun: readHtmlPreviewUrl() !== null,
      }),
    };
  } catch (error) {
    // The rest of the page still helps when the content is lost.
    if (error instanceof StorageNotFoundError) return null;
    throw error;
  }
}
