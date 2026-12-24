import type { Actor } from "@/lib/auth/actor";
import type { Task } from "@/lib/tasks";
import { loadTaskForm } from "../data";
import { isTaskId } from "./task-id";

/** Who worked when is only there with the right to the history of the task. */
export const seesHistory = ({ updatedAt }: Task) => updatedAt !== null;

/**
 * The task of an address for its history. Null when the actor does not see the task there, and just
 * the same without the right to its history.
 */
export async function taskWithHistory(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  taskId: string,
) {
  if (![workspaceId, projectId, taskId].every(isTaskId)) return null;
  const data = await loadTaskForm(actor, workspaceId, projectId, taskId);
  return data?.task && seesHistory(data.task)
    ? { task: data.task, canEdit: data.canEdit }
    : null;
}
