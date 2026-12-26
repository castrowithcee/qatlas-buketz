import { dispensableCursorSchema } from "@/lib/api/endpoints/dateiaufraeumen";
import { decodeCursor, encodeCursor } from "@/lib/api/query";
import type { DispensableCursor } from "@/lib/files/dispensable";
import type { DispensableList } from "@/lib/files/rules";
import { MAX_PARTS } from "./address";
import { CLEANUP_LISTS } from "./cleanup-lists";

/** What the address of the cleanup page says. Whatever is invalid is left out without a word. */

const LIST_PARAM = "liste";
const PARTS_PARAM = "seiten";
const START_PARAM = "ab";

export type CleanupAddress = {
  list: DispensableList;
  parts: number;
  after: DispensableCursor | null;
};

function cursorOf(value: string | null): DispensableCursor | null {
  if (!value) return null;
  try {
    return decodeCursor(value, dispensableCursorSchema);
  } catch {
    return null;
  }
}

export function readCleanup(params: URLSearchParams): CleanupAddress {
  const parts = Number(params.get(PARTS_PARAM));
  const param = params.get(LIST_PARAM);
  return {
    list: CLEANUP_LISTS.find((one) => one.param === param)?.id ?? "unused",
    parts: Number.isInteger(parts)
      ? Math.min(Math.max(parts, 1), MAX_PARTS)
      : 1,
    after: cursorOf(params.get(START_PARAM)),
  };
}

/** The query of the address, with "?" or empty. */
export function cleanupQuery({ list, parts, after }: CleanupAddress): string {
  const query = new URLSearchParams();
  const { param } = CLEANUP_LISTS.find(({ id }) => id === list)!;
  if (param) query.set(LIST_PARAM, param);
  if (after) query.set(START_PARAM, encodeCursor(after));
  if (parts > 1) query.set(PARTS_PARAM, String(parts));
  const written = query.toString();
  return written && `?${written}`;
}
