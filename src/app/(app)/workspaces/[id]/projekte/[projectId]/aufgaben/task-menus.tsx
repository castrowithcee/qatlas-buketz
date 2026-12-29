import type { ReactNode } from "react";
import type { ListTask } from "./list-data";
import { projectIdOf, type TaskPlace } from "./place";
import { statusChoices } from "./task-facts";
import { TaskMenusProvider, type MenuTask } from "./task-item-menu";
import type { ViewSource } from "./view-options";

/** Around a view of tasks, inside of its StatusChangeProvider: each task can have a TaskItemMenu. */
export function TaskMenus({
  place,
  source,
  children,
}: {
  place: TaskPlace;
  source: ViewSource;
  children: ReactNode;
}) {
  return (
    <TaskMenusProvider
      workspaceId={place.workspaceId}
      statuses={statusChoices(source)}
      people={source.people}
    >
      {children}
    </TaskMenusProvider>
  );
}

export const menuTaskOf = (place: TaskPlace, task: ListTask): MenuTask => ({
  id: task.id,
  shortId: task.shortId,
  title: task.title,
  version: task.version,
  status: task.status,
  assignee: task.assignee,
  deadline: task.deadline,
  projectId: projectIdOf(place, task),
});
