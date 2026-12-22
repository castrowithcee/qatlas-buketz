import { TabNav } from "@/app/_ui/tab-nav";
import { TASK_VIEWS, type TaskView } from "./task-views";

/** The choice between the views of the tasks; with a single view there is nothing to choose. */
export function TaskViewNav({
  workspaceId,
  projectId,
  current,
  query,
  views = TASK_VIEWS,
}: {
  workspaceId: string;
  projectId: string;
  /** Path of the shown view; the address is another one while a task lies over it. */
  current: TaskView["path"];
  /** The display options, which every view takes over. */
  query: string;
  views?: readonly TaskView[];
}) {
  if (views.length < 2) return null;
  return (
    <TabNav
      label="Ansichten"
      current={current(workspaceId, projectId)}
      items={views.map(({ title, path }) => ({
        title,
        href: path(workspaceId, projectId),
        query,
      }))}
    />
  );
}
