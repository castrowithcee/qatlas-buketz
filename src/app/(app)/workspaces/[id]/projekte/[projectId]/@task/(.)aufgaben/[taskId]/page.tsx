import type { Metadata } from "next";
import { openTask } from "../../../aufgaben/detail/open-task";
import { isTaskId } from "../../../aufgaben/detail/task-id";
import { TaskDetail } from "../../../aufgaben/detail/task-detail";

export const metadata: Metadata = { title: "Aufgabe – Buketz" };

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
