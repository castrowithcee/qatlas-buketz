import type { TrashActions } from "@/app/_ui/search/restore";
import {
  previewRestoreAction,
  restoreAction,
  restoreTargetsAction,
} from "./actions";

export const trashActions: TrashActions = {
  restore: restoreAction,
  preview: previewRestoreAction,
  targets: restoreTargetsAction,
};
