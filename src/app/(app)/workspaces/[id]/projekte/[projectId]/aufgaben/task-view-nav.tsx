import { TabNav } from "@/app/_ui/tab-nav";
import { TASK_VIEWS, type TaskView } from "./task-views";

/** The choice between the views of the tasks; with a single view there is nothing to choose. */
export function TaskViewNav({
  workspaceId,
  projectId,
  views = TASK_VIEWS,
}: {
  workspaceId: string;
  projectId: string;
  views?: readonly TaskView[];
}) {
  if (views.length < 2) return null;
  return (
    <TabNav
      label="Ansichten"
      items={views.map(({ title, path }) => ({
        title,
        href: path(workspaceId, projectId),
      }))}
    />
  );
}
