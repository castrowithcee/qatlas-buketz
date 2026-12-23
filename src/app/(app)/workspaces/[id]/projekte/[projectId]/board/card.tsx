import Link from "next/link";
import { DragHandle } from "@/app/_ui/drag";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { Status } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { MoveMenu } from "../aufgaben/arrange";
import type { ListTask } from "../aufgaben/list-data";
import type { MoveChoice } from "../aufgaben/move-target";
import { ParentHint, subtaskProgress } from "../aufgaben/subtask-info";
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
  workspaceId,
  projectId,
  task,
  source,
  columns,
  moves,
  canEdit,
}: {
  workspaceId: string;
  projectId: string;
  task: ListTask;
  source: ViewSource;
  columns: ViewOptions["columns"];
  /** Where the task can go while the columns are sections. */
  moves?: MoveChoice[];
  canEdit: boolean;
}) {
  const progress = subtaskProgress(task);
  return (
    <li
      data-drag-item={canEdit ? task.id : undefined}
      className="border-line bg-surface rounded-box flex flex-col border text-sm"
    >
      {(task.parent || task.hiddenParent) && (
        <div className="px-3 pt-2">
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
      <Link
        href={taskPath(workspaceId, projectId, task.id)}
        className="flex min-w-0 flex-col justify-center gap-1 px-3 py-2"
      >
        <span className="font-medium break-words">
          {task.incomplete && <IncompleteMark />}
          {task.milestone && <MilestoneMark />}
          {task.title}
        </span>
        <span className="text-muted flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* A column by status says it already. */}
          {!canEdit && columns !== "status" && (
            <Status {...statusOf(task, source)} />
          )}
          {progress && <span>Unteraufgaben: {progress} abgeschlossen</span>}
          <TaskFacts task={task} source={source} />
        </span>
      </Link>
      {canEdit && (
        <div className="flex flex-wrap items-center justify-between">
          <DragHandle />
          {moves ? (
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
