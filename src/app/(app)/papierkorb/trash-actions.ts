import type { TrashActions } from "@/app/_ui/search/restore";
import {
  previewRestoreAction,
  restoreAction,
  restoreTargetsAction,
  takeBackRestoreAction,
} from "./actions";

export const trashActions: TrashActions = {
  restore: restoreAction,
  preview: previewRestoreAction,
  takeBack: takeBackRestoreAction,
  targets: restoreTargetsAction,
};
