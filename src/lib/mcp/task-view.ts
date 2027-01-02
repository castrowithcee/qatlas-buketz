import { taskPath } from "@/lib/auth/routes";
import type { TaskNames } from "@/lib/tasks/context";
import { addressOf } from "./address";
import { lean, type Named, type Row } from "./params";

/** One task as get_task and get_next_task show it: names for ids, its address, and nothing that says nothing. */

type TaskDate = { date?: string; at?: string } | null | undefined;

/** A day is shorter as text, a point in time keeps its zone. */
const shortDate = (value: TaskDate) => value?.date ?? value;

/** What the API did not name stays an id. */
const namedBy = (task: Row, names: TaskNames | null | undefined): Row => ({
  ...(names && {
    status: names.status,
    type: names.type,
    labels: names.labels.join(", "),
    assignee: names.assignee ?? task.assignee,
  }),
});

/** task: as the API answers it with workspaceId and names. */
export function shownTask({ workspaceId, names, ...task }: Row): Row {
  const projects = task.projects as Named[] | undefined;
  const shown: Row = {
    ...task,
    ...namedBy(task, names as TaskNames | null | undefined),
    hiddenDependencies: lean((task.hiddenDependencies ?? {}) as Row),
    links: lean((task.links ?? {}) as Row),
    ...(task.statusCategory === "open" && { statusCategory: null }),
    planned: shortDate(task.planned as TaskDate),
    deadline: shortDate(task.deadline as TaskDate),
  };
  const first = projects?.[0];
  if (first && typeof workspaceId === "string") {
    const path = taskPath(workspaceId, first.id, task.id as string);
    // The address holds the ids of the task and of its one project.
    Object.assign(shown, { url: addressOf(path), id: null });
    if (projects.length === 1) shown.projects = first.name;
  }
  return lean(shown);
}
