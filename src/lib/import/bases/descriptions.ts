import {
  namedPieces,
  replacePieces,
  type NamedPiece,
} from "@/lib/inspection/copy-content";
import { parseOwnAddress } from "@/lib/links/address";
import type { ResolvedFile } from "./files";

/**
 * The description of an entry as it is here. An id in it is one of the source: the reference or mention keeps its
 * words and names nothing, unless it is a file that came along. An address with its host leads where it says, one
 * without it leads into the instance of the source. Without database access.
 */

/** Of no instance, only to read an address without one. */
const NOWHERE = new URL("https://source.invalid");
const LABEL = /\[((?:[^[\]\\]|\\.)*)\]/;

type Named = { fileId: string | null } | null;
/** What the piece names in the source. Null when that is nothing, or no object of it. */
function namedIn({ text, target, address }: NamedPiece): Named {
  if (target) return { fileId: target.kind === "file" ? target.id : null };
  // By itself it is only a text.
  if (!address?.startsWith("/") || !LABEL.test(text)) return null;
  const own = parseOwnAddress(address, NOWHERE);
  return {
    fileId: own?.kind === "file" && address.startsWith("/api/") ? own.id : null,
  };
}

const mayName = (text: string) => /:(?:ref|mention)\[|\]\(\s*<?\//.test(text);

export const filesInDescription = (text: string): string[] =>
  mayName(text)
    ? namedPieces(text).flatMap((piece) => namedIn(piece)?.fileId ?? [])
    : [];

export const descriptionHere = (
  text: string,
  /** By their id in the source. */
  files: ReadonlyMap<string, Pick<ResolvedFile, "fileId">>,
): string =>
  mayName(text)
    ? replacePieces(text, (piece) => {
        const named = namedIn(piece);
        if (!named) return piece.text;
        const { fileId } = named;
        const here = fileId && files.get(fileId)?.fileId;
        return here
          ? piece.text.replace(new RegExp(fileId, "i"), here)
          : (LABEL.exec(piece.text)?.[1] ?? "");
      })
    : text;
