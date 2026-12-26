import {
  BOARD_CONTENT_JOB,
  BOARD_REWRITE_JOB,
  BOARD_VERSION_JOB,
  cleanUpBoardGuests,
  deleteCoveredBoardHistory,
  followBoardContent,
  purgeTrashedBoards,
  rewriteGrownBoard,
  saveRestingBoard,
} from "@/lib/boards";
import type { JobHandlers } from "../registry";

export const boardsHandlers: JobHandlers = {
  [BOARD_CONTENT_JOB]: followBoardContent,
  [BOARD_VERSION_JOB]: saveRestingBoard,
  [BOARD_REWRITE_JOB]: rewriteGrownBoard,
  "board_history.cleanup": deleteCoveredBoardHistory,
  "boards.purge": purgeTrashedBoards,
  "board_guests.cleanup": cleanUpBoardGuests,
};
