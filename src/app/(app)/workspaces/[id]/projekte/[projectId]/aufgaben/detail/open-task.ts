import { notFound } from "next/navigation";
import { requireProject } from "../../project";
import { loadTaskForm } from "../data";
import type { TaskContext } from "./context";

/** The access check and the data of both pages of a task. */
export async function openTask({
  id,
  projectId,
  taskId,
}: {
  id: string;
  projectId: string;
  taskId: string;
}): Promise<TaskContext> {
  const { actor } = await requireProject(id, projectId);
  const data = await loadTaskForm(actor, id, projectId, taskId);
  if (!data?.task) notFound();
  const { task, canEdit, controls, values, statuses } = data;
  return {
    actor,
    workspaceId: id,
    projectId,
    task,
    canEdit,
    controls,
    values,
    statuses,
  };
}
