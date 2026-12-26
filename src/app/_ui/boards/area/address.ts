import type { BoardSort } from "@/lib/boards";
import { PLACE_PARAM } from "../../files/subject";

/** What the address of the boards of a workspace says. Whatever is invalid is left out. */

const VIEW_PARAM = "darstellung";
const SORT_PARAM = "sortierung";
/** How many parts are shown. */
const PARTS_PARAM = "seiten";
/** Behind how many boards the list begins. */
const START_PARAM = "ab";

export const BOARDS_PER_PART = 60;
/** The browser draws every tile, so more start a list of their own. */
export const MAX_PARTS = 10;

export type BoardsAddress = {
  view: "tiles" | "table";
  sort: BoardSort;
  placeIds: string[];
  parts: number;
  start: number;
};

export function readBoards(params: URLSearchParams): BoardsAddress {
  const parts = Number(params.get(PARTS_PARAM));
  const start = Number(params.get(START_PARAM));
  return {
    view: params.get(VIEW_PARAM) === "tabelle" ? "table" : "tiles",
    sort: params.get(SORT_PARAM) === "name" ? "name" : "changed",
    placeIds: [...new Set(params.getAll(PLACE_PARAM))],
    parts: Number.isInteger(parts)
      ? Math.min(Math.max(parts, 1), MAX_PARTS)
      : 1,
    start: Number.isSafeInteger(start) && start > 0 ? start : 0,
  };
}

/** What of the address stays whatever places are chosen. */
export const shownAs = ({
  view,
  sort,
}: Pick<BoardsAddress, "view" | "sort">): Record<string, string> => ({
  ...(view === "table" && { [VIEW_PARAM]: "tabelle" }),
  ...(sort === "name" && { [SORT_PARAM]: "name" }),
});

/** The query of the address, with "?" or empty. */
export function boardsQuery(address: BoardsAddress): string {
  const { placeIds, parts, start } = address;
  const query = new URLSearchParams(shownAs(address));
  for (const id of placeIds) query.append(PLACE_PARAM, id);
  if (start > 0) query.set(START_PARAM, String(start));
  if (parts > 1) query.set(PARTS_PARAM, String(parts));
  const written = query.toString();
  return written && `?${written}`;
}
