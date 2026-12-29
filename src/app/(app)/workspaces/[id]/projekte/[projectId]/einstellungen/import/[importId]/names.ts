import type { Actor } from "@/lib/auth/actor";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getProjectFields } from "@/lib/fields";
import { getTask, listProjectPeople } from "@/lib/tasks";
import type { Names } from "../value-text";

/** Every entry by id, also those that can no longer be chosen. */
export async function loadNames(
  actor: Actor,
  workspaceId: string,
  projectId: string,
): Promise<Names["names"]> {
  const workspace = await getWorkspaceCatalogs(actor, workspaceId);
  const people = await listProjectPeople(actor, projectId);
  const fields = await getProjectFields(actor, projectId, "task");
  const entries = [
    ...(workspace
      ? [
          ...workspace.catalogs.statuses,
          ...workspace.catalogs["task-types"],
          ...workspace.catalogs.labels,
        ]
      : []),
    ...(people ?? []),
    ...fields.flatMap(({ fieldId, name, options }) => [
      { id: fieldId, name },
      ...options,
    ]),
  ];
  return new Map(entries.map(({ id, name }) => [id, name]));
}

/** Titles of the tasks the actor sees, by id. For the few of one page. */
export async function loadTitles(
  actor: Actor,
  taskIds: Iterable<string>,
): Promise<Names["titles"]> {
  const titles = new Map<string, string>();
  for (const id of new Set(taskIds)) {
    const task = await getTask(actor, id, ["title"]);
    if (task?.title !== undefined) titles.set(id, task.title);
  }
  return titles;
}
