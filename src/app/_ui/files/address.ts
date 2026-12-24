import type { FileEntryCursor } from "@/lib/files";
import { fileEntryCursorSchema } from "@/lib/api/endpoints/dateiablage";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import { PLACE_PARAM } from "./subject";

/** What the address of a list of files says. Whatever is invalid is left out without a word. */

/** How many parts are shown. */
const PARTS_PARAM = "seiten";
/** Behind which entry the list begins. */
const START_PARAM = "ab";

export const ENTRIES_PER_PART = 100;
/** The browser draws every row, so more start a list of their own. */
export const MAX_PARTS = 10;

export type ListAddress = {
  placeIds: string[];
  parts: number;
  after: FileEntryCursor | null;
};

function cursorOf(value: string | null): FileEntryCursor | null {
  if (!value) return null;
  try {
    const cursor = decodeCursor(value, fileEntryCursorSchema);
    // Postgres takes no NUL.
    return cursor.name.includes("\0") ? null : cursor;
  } catch {
    return null;
  }
}

export function readList(params: URLSearchParams): ListAddress {
  const parts = Number(params.get(PARTS_PARAM));
  return {
    placeIds: [...new Set(params.getAll(PLACE_PARAM))],
    parts: Number.isInteger(parts)
      ? Math.min(Math.max(parts, 1), MAX_PARTS)
      : 1,
    after: cursorOf(params.get(START_PARAM)),
  };
}

/** The query of the address, with "?" or empty. */
export function listQuery({ placeIds, parts, after }: ListAddress): string {
  const query = new URLSearchParams(placeIds.map((id) => [PLACE_PARAM, id]));
  if (after) query.set(START_PARAM, encodeCursor(after));
  if (parts > 1) query.set(PARTS_PARAM, String(parts));
  const written = query.toString();
  return written && `?${written}`;
}
