import { purgeTrashedBoards } from "@/lib/boards";
import type { JobHandlers } from "../registry";

export const boardsHandlers: JobHandlers = {
  "boards.purge": purgeTrashedBoards,
};
