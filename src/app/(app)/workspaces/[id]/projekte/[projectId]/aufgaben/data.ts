import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectFields } from "@/lib/fields";
import { getTaskView } from "@/lib/tasks";
import { readProject } from "../project";
import { controlsOf, quickAddOf, valuesOf } from "./values";

/**
 * Everything the pages and actions of one task need, or of a new one (taskId null). Null when the
 * task is not part of this project or the actor does not see it.
 */
export async function loadTaskForm(
  actor: Actor,
  workspaceId: string,
  projectId: string,
  taskId: string | null,
) {
  const project = await readProject(actor, projectId);
  if (!project || project.workspaceId !== workspaceId) return null;
  const view = await getTaskView(actor, projectId, taskId);
  const data = view && (await getWorkspaceCatalogs(actor, workspaceId));
  if (!view || !data) return null;
  const source = {
    task: view.task,
    statuses: data.catalogs.statuses,
    types: data.catalogs["task-types"],
    labels: data.catalogs.labels,
    people: view.people,
    fields: await getProjectFields(actor, projectId, "task"),
  };
  const controls = controlsOf(source);
  return {
    project,
    ...view,
    controls,
    values: valuesOf(source, controls),
    quickAdd: quickAddOf(source),
  };
}
