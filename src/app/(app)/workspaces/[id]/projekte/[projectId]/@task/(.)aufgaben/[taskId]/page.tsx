import type { Metadata } from "next";
import { fileAction } from "@/app/_ui/files/actions";
import {
  findManagerAction,
  handOverPlacesAction,
  handoverSetupAction,
  previewPlacesHandoverAction,
} from "@/app/_ui/handover-actions";
import { pageAction } from "@/app/_ui/page-actions";
import {
  olderPageHistoryAction,
  olderPageVersionsAction,
  restoreVersionAction,
  saveVersionAction,
} from "@/app/_ui/page-version-actions";
import { archiveProjectAction, renameProjectAction } from "../../../../actions";
import {
  quickAddAction,
  saveValueAction,
  setStatusAction,
} from "../../../aufgaben/actions";
import { changeLinkAction, searchTargetsAction } from "@/app/_ui/link-actions";
import { arrangeAction } from "../../../aufgaben/arrange-actions";
import { moveDeadlineAction } from "../../../aufgaben/deadline-actions";
import { moveToProjectAction } from "../../../aufgaben/project-move-actions";
import { savedViewAction } from "../../../aufgaben/saved-view-actions";
import {
  linkTasksAction,
  rescheduleAction,
} from "../../../aufgaben/schedule-actions";
import { addSubtaskAction } from "../../../aufgaben/subtask-actions";
import {
  deleteTaskAction,
  previewDeletionAction,
  restoreTaskAction,
} from "../../../einstellungen/papierkorb/actions";
import { dayTasksAction } from "../../../kalender/day-actions";
import { OpenTask } from "../../../aufgaben/detail/open-task";
import { isTaskId } from "../../../aufgaben/detail/task-id";

export const metadata: Metadata = { title: "Aufgabe – Qatlas One" };

// The actions of the view behind. Without them in this page Next.js hands a call on to the page of
// the view, and its answer empties the view while the task lies beside it.
void [
  archiveProjectAction,
  renameProjectAction,
  addSubtaskAction,
  arrangeAction,
  dayTasksAction,
  deleteTaskAction,
  fileAction,
  findManagerAction,
  handOverPlacesAction,
  handoverSetupAction,
  previewPlacesHandoverAction,
  linkTasksAction,
  moveDeadlineAction,
  moveToProjectAction,
  olderPageHistoryAction,
  olderPageVersionsAction,
  previewDeletionAction,
  quickAddAction,
  rescheduleAction,
  restoreTaskAction,
  restoreVersionAction,
  savedViewAction,
  saveValueAction,
  saveVersionAction,
  setStatusAction,
  changeLinkAction,
  searchTargetsAction,
  // Of the sidebar.
  pageAction,
];

/** A task opened from within the project, shown beside the view. */
export default async function TaskInPane({
  params,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
}) {
  const address = await params;
  // Such as aufgaben/neu: TaskPane loads it as a whole page.
  if (!isTaskId(address.taskId)) return null;
  return <OpenTask {...address} isOver />;
}
