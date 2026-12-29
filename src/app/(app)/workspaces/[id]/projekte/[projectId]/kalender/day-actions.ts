"use server";

import { getTimeZone } from "@/lib/accounts/time-zone";
import { loadMyTasks, placeOwnTasks } from "../../../aufgaben/data";
import { loadViewSource, withPeopleOf } from "../aufgaben/list-data";
import { projectIdOf } from "../aufgaben/place";
import { statusOf } from "../aufgaben/task-facts";
import { sessionActor } from "../aufgaben/task-request";
import { isTaskId } from "../aufgaben/detail/task-id";
import { readView } from "../aufgaben/view-options";
import { readProject } from "../project";
import { isDay } from "./address";
import { loadDay } from "./data";
import type { NamedDay } from "./month-days";

/**
 * The tasks of one day by name, further ones besides the `first`. Filter and order come from the
 * display options in `query`. Null when there is nothing to show to this account.
 */
export async function dayTasksAction(
  place: { workspaceId: string; projectId: string | null },
  query: string,
  day: string,
  first: number,
): Promise<NamedDay | null> {
  const who = await sessionActor();
  const { workspaceId, projectId } = place;
  if (!who || !isTaskId(String(workspaceId)) || !isDay(String(day))) {
    return null;
  }
  let own: Awaited<ReturnType<typeof loadMyTasks>> = null;
  let source;
  if (projectId === null) {
    own = await loadMyTasks(who, workspaceId);
    source = own?.source;
  } else {
    if (!isTaskId(String(projectId))) return null;
    const project = await readProject(who, projectId);
    if (project?.workspaceId !== workspaceId) return null;
    source = (await loadViewSource(who, workspaceId, projectId))?.source;
  }
  if (!source) return null;
  const params = new URLSearchParams(String(query));
  source = await withPeopleOf(who, source, [params]);
  const found = await loadDay(
    who,
    projectId === null ? { workspaceId } : { projectId },
    source,
    readView(params, source),
    day,
    await getTimeZone(who),
    Number.isSafeInteger(first) && first > 0 ? first : 0,
  );
  if (!found) return null;
  const tasks = own ? placeOwnTasks(found.tasks, own.projects) : found.tasks;
  return {
    count: found.count,
    tasks: tasks.map((task) => ({
      id: task.id,
      title: task.title,
      mark: statusOf(task, source).mark,
      color: statusOf(task, source).color,
      projectId: projectId ?? projectIdOf(own!.place, task),
    })),
  };
}
