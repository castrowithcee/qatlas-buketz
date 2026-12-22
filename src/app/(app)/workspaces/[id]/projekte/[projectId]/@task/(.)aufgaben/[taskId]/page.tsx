import type { Metadata } from "next";
import {
  quickAddAction,
  saveValueAction,
  setStatusAction,
} from "../../../aufgaben/actions";
import { arrangeAction } from "../../../aufgaben/arrange-actions";
import { savedViewAction } from "../../../aufgaben/saved-view-actions";
import { openTask } from "../../../aufgaben/detail/open-task";
import { isTaskId } from "../../../aufgaben/detail/task-id";
import { TaskDetail } from "../../../aufgaben/detail/task-detail";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

// The actions of the view behind. Without them in this page Next.js hands a call on to the page of
// the view, and its answer empties the view while the task lies beside it.
void [
  arrangeAction,
  quickAddAction,
  savedViewAction,
  saveValueAction,
  setStatusAction,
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
  return <TaskDetail {...await openTask(address)} />;
}
