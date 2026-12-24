import { buffer } from "node:stream/consumers";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { StorageNotFoundError } from "@/lib/storage";
import { withContent, type StoredContent } from "./contents";

/** The symbols in an archive of pages. A page that is there already keeps the one it has. */

export type ArchivedSymbol = NonNullable<
  PageArchiveManifest["pages"][number]["symbol"]
>;

/** Null when it is no longer in the storage. */
export async function readSymbolImage(
  content: StoredContent,
): Promise<Buffer | null> {
  try {
    return await withContent(content, (stream) => buffer(stream));
  } catch (error) {
    if (error instanceof StorageNotFoundError) return null;
    throw error;
  }
}
