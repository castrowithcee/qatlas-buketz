import type { Actor } from "@/lib/auth/actor";
import { StorageNotFoundError } from "@/lib/storage";
import { getDownload } from "./index";
import { textStart, UNKNOWN_CONTENT_TYPE } from "./rules";

/** In bytes, how much of a text is shown. */
export const TEXT_PREVIEW_BYTES = 200_000;

export type TextPreview = { text: string; isCut: boolean };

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
  try {
    const content = await open({
      start: 0,
      end: Math.min(size, TEXT_PREVIEW_BYTES) - 1,
    });
    const text = textStart(Buffer.concat(await content.toArray()), isCut);
    return text === null ? null : { text, isCut };
  } catch (error) {
    // The rest of the page still helps when the content is lost.
    if (error instanceof StorageNotFoundError) return null;
    throw error;
  }
}
