import { taskPath } from "@/lib/auth/routes";
import { getTaskLinks } from "@/lib/tasks";
import type { TaskContext } from "./context";
import { SubtaskList } from "./subtask-list";

export async function SubtasksSection({
  actor,
  workspaceId,
  projectId,
  task,
  canEdit,
  statuses,
}: TaskContext) {
  const { subtasks, hiddenSubtasks } = task;
  if (!canEdit && subtasks.length + hiddenSubtasks === 0) return null;
  const links = await getTaskLinks(
    actor,
    projectId,
    subtasks.map(({ id }) => id),
  );
  return (
    <SubtaskList
      target={{ workspaceId, projectId, taskId: task.id }}
      version={task.version}
      done={task.statusCategory === "done"}
      counts={{
        subtasks,
        hiddenSubtasks,
        openSubtasks: task.openSubtasks,
      }}
      entries={subtasks.map((subtask) => {
        const link = links.find(({ id }) => id === subtask.id);
        const next = statuses.find((status) =>
          subtask.statusCategory === "done"
            ? status.active && status.category === "open"
            : status.isDefaultDone,
        );
        return {
          ...subtask,
          href: link?.projectId
            ? taskPath(workspaceId, link.projectId, subtask.id)
            : null,
          check:
            link?.editable && link.projectId && next
              ? {
                  projectId: link.projectId,
                  version: link.version,
                  nextStatus: next.id,
                  color: statuses.find(({ id }) => id === link.status)?.color,
                }
              : null,
        };
      })}
      parentId={task.parent?.id ?? null}
      hasParent={task.parent !== null || task.hiddenParent}
      canEdit={canEdit}
    />
  );
}
