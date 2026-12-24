import { buffer } from "node:stream/consumers";
import type { Actor } from "@/lib/auth/actor";
import type { PageArchiveManifest } from "@/lib/export/page-format";
import { StorageNotFoundError } from "@/lib/storage";
import {
  changeSymbol,
  isSymbolName,
  setSymbolImage,
  type SymbolTarget,
} from "@/lib/symbols";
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

/** For a page that was just created. What a symbol cannot be stays out, the page comes without it. */
export async function addSymbol(
  actor: Actor,
  pageId: string,
  symbol: ArchivedSymbol,
  image: Buffer | null,
): Promise<void> {
  const target: SymbolTarget = { kind: "page", id: pageId };
  let version = 0;
  if (image) {
    const set = await setSymbolImage(actor, target, {
      version,
      content: image,
    });
    if (set.status === "changed") version = set.symbol.version;
  }
  const { icon, color } = symbol;
  await changeSymbol(actor, target, {
    version,
    icon: icon !== null && isSymbolName(icon) ? icon : null,
    color,
    showsImage: version > 0 && symbol.showsImage,
  });
}
