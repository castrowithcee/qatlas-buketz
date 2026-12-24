import Link from "next/link";
import { DragHandle } from "@/app/_ui/drag";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { Status } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { MoveMenu } from "../aufgaben/arrange";
import type { ListTask } from "../aufgaben/list-data";
import type { MoveChoice } from "../aufgaben/move-target";
import {
  canLeave,
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import { TaskMoveMenu } from "../aufgaben/project-move";
import { ParentHint } from "../aufgaben/subtask-info";
import {
  statusChoices,
  statusOf,
  TaskFacts,
  TaskStatusMenu,
} from "../aufgaben/task-facts";
import type { ViewOptions, ViewSource } from "../aufgaben/view-options";
import { StatusMoveMenu } from "./status-lanes";

/** One task of the board, with what its row in the list shows. */
export function TaskCard({
  place,
  task,
  source,
  columns,
  project,
  moves,
}: {
  place: TaskPlace;
  task: ListTask;
  source: ViewSource;
  columns: ViewOptions["columns"];
  /** The one of the column, when the columns are projects. */
  project?: string;
  /** Where the task can go while the columns are sections. */
  moves?: MoveChoice[];
}) {
  const { workspaceId } = place;
  const { canEdit } = projectOf(place, task);
  const entry = entryOf(task, project);
  // By status and section a card changes its column, too.
  const canDrag = canEdit && (!project || canLeave(place, task, project));
  return (
    <li
      data-drag-item={canDrag ? entry : undefined}
      className="border-line bg-bg rounded-box flex flex-col border text-sm"
    >
      <Link
        href={taskPath(workspaceId, projectIdOf(place, task), task.id)}
        className="flex min-w-0 flex-col justify-center gap-2 px-3 py-2.5"
      >
        <span className="font-medium break-words">
          {task.incomplete && <IncompleteMark />}
          {task.milestone && <MilestoneMark />}
          {task.title}
        </span>
        <span className="text-muted flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[0.8125rem] empty:hidden">
          {/* A column by status says it already. */}
          {!canEdit && columns !== "status" && (
            <Status {...statusOf(task, source)} />
          )}
          <TaskFacts task={task} source={source} card />
        </span>
      </Link>
      {(task.parent || task.hiddenParent) && (
        <div className="px-3 pb-1">
          <ParentHint
            parent={task.parent}
            hidden={task.hiddenParent}
            href={
              task.parent && task.parentProjectId
                ? taskPath(workspaceId, task.parentProjectId, task.parent.id)
                : null
            }
          />
        </div>
      )}
      {canEdit && (
        <div className="flex flex-wrap items-center justify-between">
          {canDrag && <DragHandle />}
          {project ? (
            <>
              <TaskStatusMenu task={task} source={source} />
              <TaskMoveMenu entry={entry} title={task.title} />
            </>
          ) : moves ? (
            <>
              <TaskStatusMenu task={task} source={source} />
              <MoveMenu taskId={task.id} title={task.title} choices={moves} />
            </>
          ) : (
            <StatusMoveMenu
              taskId={task.id}
              version={task.version}
              title={task.title}
              choices={statusChoices(source).filter(
                ({ id }) => id !== task.status,
              )}
            />
          )}
        </div>
      )}
    </li>
  );
}
