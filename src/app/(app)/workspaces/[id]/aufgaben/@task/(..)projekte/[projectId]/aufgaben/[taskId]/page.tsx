import type { Metadata } from "next";
import { pageAction } from "@/app/_ui/page-actions";
import { requireSession } from "@/lib/auth/page";
import {
  addMyTaskAction,
  myTaskFormAction,
  myViewAction,
} from "../../../../../actions";
import { LostTask } from "../../../../../live-tasks";
import {
  saveValueAction,
  setStatusAction,
} from "../../../../../../projekte/[projectId]/aufgaben/actions";
import { moveDeadlineAction } from "../../../../../../projekte/[projectId]/aufgaben/deadline-actions";
import { moveToProjectAction } from "../../../../../../projekte/[projectId]/aufgaben/project-move-actions";
import {
  linkTasksAction,
  rescheduleAction,
} from "../../../../../../projekte/[projectId]/aufgaben/schedule-actions";
import { addSubtaskAction } from "../../../../../../projekte/[projectId]/aufgaben/subtask-actions";
import {
  deleteTaskAction,
  previewDeletionAction,
  restoreTaskAction,
} from "../../../../../../projekte/[projectId]/einstellungen/papierkorb/actions";
import { dayTasksAction } from "../../../../../../projekte/[projectId]/kalender/day-actions";
import { OpenTask } from "../../../../../../projekte/[projectId]/aufgaben/detail/open-task";
import { isTaskId } from "../../../../../../projekte/[projectId]/aufgaben/detail/task-id";
import {
  readProject,
  sessionActor,
} from "../../../../../../projekte/[projectId]/project";

export const metadata: Metadata = { title: "Aufgabe – Qatlas One" };

// The actions of the page behind. Without them in this page Next.js hands a call on to that page,
// and its answer empties the view while the task lies beside it.
void [
  addMyTaskAction,
  addSubtaskAction,
  dayTasksAction,
  deleteTaskAction,
  linkTasksAction,
  moveDeadlineAction,
  moveToProjectAction,
  myTaskFormAction,
  myViewAction,
  previewDeletionAction,
  rescheduleAction,
  restoreTaskAction,
  saveValueAction,
  setStatusAction,
  // Of the sidebar.
  pageAction,
];

/** A task opened from "Meine Aufgaben", shown beside the view. */
export default async function MyTaskInPane({
  params,
}: {
  params: Promise<{ id: string; projectId: string; taskId: string }>;
}) {
  const address = await params;
  const { id, projectId, taskId } = address;
  // Such as aufgaben/neu: LiveTasks loads it as a whole page.
  if (!isTaskId(taskId)) return null;
  await requireSession();
  const actor = await sessionActor();
  const project = actor && (await readProject(actor, projectId));
  // Not 404, which would take the whole page away.
  if (project?.workspaceId !== id) return <LostTask projectId={projectId} />;
  return <OpenTask {...address} isOver />;
}
