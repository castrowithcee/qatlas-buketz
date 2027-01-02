import { notFound } from "next/navigation";
import { ShortIdProject } from "@/app/_ui/short-id";
import { getTrashedTask } from "@/lib/tasks";
import { requireProject } from "../../project";
import { loadTaskForm } from "../data";
import type { CommentFocus } from "@/app/_ui/comments/comment-data";
import { TaskDetail } from "./task-detail";
import { TaskStand } from "./task-stand";

/** The access check and the content of both pages of a task. */
export async function OpenTask({
  id,
  projectId,
  taskId,
  focus,
  isOver = false,
}: {
  id: string;
  projectId: string;
  taskId: string;
  focus?: CommentFocus;
  /** It lies over a view, which a 404 would take away. */
  isOver?: boolean;
}) {
  const { actor, project } = await requireProject(id, projectId);
  const data = await loadTaskForm(actor, id, projectId, taskId);
  const task = data?.task;
  const place = { accountId: actor.accountId, projectId, taskId };
  if (!task) {
    // Null without project.edit, and for a task that never was in this project.
    const trashed = await getTrashedTask(actor, projectId, taskId);
    // Around both, so that the open task keeps its state when it is deleted.
    return (
      <ShortIdProject hidden={project.hidesShortIds}>
        <TaskStand
          {...place}
          found={false}
          controls={[]}
          trash={trashed && { version: trashed.version }}
          isOver={isOver}
        >
          {!isOver && <NoTask />}
        </TaskStand>
      </ShortIdProject>
    );
  }
  const { canEdit, controls, values, statuses, lists } = data;
  return (
    <ShortIdProject hidden={project.hidesShortIds}>
      <TaskStand
        {...place}
        found
        canEdit={canEdit}
        controls={controls}
        trash={null}
      >
        <TaskDetail
          actor={actor}
          workspaceId={id}
          projectId={projectId}
          task={task}
          canEdit={canEdit}
          controls={controls}
          values={values}
          statuses={statuses}
          lists={lists}
          focus={focus}
        />
      </TaskStand>
    </ShortIdProject>
  );
}

/** An element, so that it answers with 404 only where TaskStand renders it. */
function NoTask(): never {
  notFound();
}
