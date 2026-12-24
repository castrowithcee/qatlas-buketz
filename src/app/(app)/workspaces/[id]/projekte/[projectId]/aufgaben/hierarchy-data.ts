import type { Actor } from "@/lib/auth/actor";
import { getTaskLinks, listSubtasksBelow } from "@/lib/tasks";
import type { ListTask } from "./list-data";

// What list, board and calendar need of the hierarchy, read once for all shown tasks.

type Group = { tasks: ListTask[] };

const withEach = <G extends Group>(
  groups: G[],
  more: (task: ListTask) => Partial<ListTask>,
): G[] =>
  groups.map((group) => ({
    ...group,
    tasks: group.tasks.map((task) => ({ ...task, ...more(task) })),
  }));

export async function withSubtasksBelow<G extends Group>(
  actor: Actor,
  projectId: string,
  groups: G[],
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

export async function withParentLinks<G extends Group>(
  actor: Actor,
  projectId: string,
  groups: G[],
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
