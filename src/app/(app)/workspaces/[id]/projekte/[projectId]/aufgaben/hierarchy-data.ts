import type { Actor } from "@/lib/auth/actor";
import { getTaskLinks, listSubtasksBelow } from "@/lib/tasks";
import type { ListGroup, ListTask } from "./list-data";

// What list and board need of the hierarchy, read once for all shown tasks.

const withEach = (
  groups: ListGroup[],
  more: (task: ListTask) => Partial<ListTask>,
): ListGroup[] =>
  groups.map((group) => ({
    ...group,
    tasks: group.tasks.map((task) => ({ ...task, ...more(task) })),
  }));

export async function withSubtasksBelow(
  actor: Actor,
  projectId: string,
  groups: ListGroup[],
) {
  const below = await listSubtasksBelow(
    actor,
    projectId,
    groups.flatMap(({ tasks }) =>
      tasks.filter((task) => task.subtasks.length > 0).map(({ id }) => id),
    ),
  );
  return withEach(groups, () => ({ below }));
}

export async function withParentLinks(
  actor: Actor,
  projectId: string,
  groups: ListGroup[],
) {
  const links = await getTaskLinks(actor, projectId, [
    ...new Set(
      groups.flatMap(({ tasks }) =>
        tasks.flatMap(({ parent }) => (parent ? [parent.id] : [])),
      ),
    ),
  ]);
  return withEach(groups, ({ parent }) => ({
    parentProjectId: links.find(({ id }) => id === parent?.id)?.projectId,
  }));
}
