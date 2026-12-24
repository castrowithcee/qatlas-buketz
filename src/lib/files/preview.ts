import type { Actor } from "@/lib/auth/actor";
import { getDownload } from "./index";
import { textStart, UNKNOWN_CONTENT_TYPE } from "./rules";

/** In bytes, how much of a text is shown. */
export const TEXT_PREVIEW_BYTES = 200_000;

export type TextPreview = { text: string; isCut: boolean };

/**
 * The start of the version that the actor would download, read without the rest. Null when it does
 * not see the file, the file is blocked or its content is no text.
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
  const chunks = await (
    await open({ start: 0, end: Math.min(size, TEXT_PREVIEW_BYTES) - 1 })
  ).toArray();
  const text = textStart(Buffer.concat(chunks), isCut);
  return text === null ? null : { text, isCut };
}
