import Link from "next/link";
import { DragHandle } from "@/app/_ui/drag";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { Status } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import { MoveMenu } from "./arrange";
import type { ListTask } from "./list-data";
import type { MoveChoice } from "./move-target";
import {
  canLeave,
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "./place";
import { TaskMoveMenu } from "./project-move";
import { SubtaskTree } from "./subtask-tree";
import { TaskCheck } from "./task-check";
import { statusOf, TaskFacts, TaskStatusMenu } from "./task-facts";
import type { ViewSource } from "./view-options";

/** One task of the list: only what it has is shown. */
export function TaskRow({
  place,
  task,
  source,
  project,
  moves,
}: {
  place: TaskPlace;
  task: ListTask;
  source: ViewSource;
  /** The one of the group, when the groups are projects. */
  project?: string;
  /** Where the task can go; present while it can be moved within the list. */
  moves?: MoveChoice[];
}) {
  const { statuses } = source;
  const { canEdit } = projectOf(place, task);
  const entry = entryOf(task, project);
  const canDrag = moves !== undefined || canLeave(place, task, project);
  const done = task.statusCategory === "done";
  const next = statuses.find((status) =>
    done ? status.active && status.category === "open" : status.isDefaultDone,
  );
  return (
    <li
      data-drag-item={canDrag ? entry : undefined}
      className="flex flex-wrap items-center gap-x-2 px-1 text-sm"
    >
      {canDrag && <DragHandle />}
      {canEdit && next && (
        <TaskCheck
          taskId={task.id}
          version={task.version}
          title={task.title}
          done={done}
          nextStatus={next.id}
        />
      )}
      <Link
        href={taskPath(place.workspaceId, projectIdOf(place, task), task.id)}
        className="flex min-w-0 flex-1 basis-40 flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1"
      >
        <span className="min-w-0 flex-1 basis-40 break-words">
          {task.incomplete && <IncompleteMark />}
          {task.milestone && <MilestoneMark />}
          {task.title}
        </span>
        <span className="text-muted flex max-w-full flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem]">
          {!canEdit && <Status {...statusOf(task, source)} />}
          <TaskFacts task={task} source={source} />
        </span>
      </Link>
      {canEdit && <TaskStatusMenu task={task} source={source} />}
      {moves ? (
        <MoveMenu taskId={task.id} title={task.title} choices={moves} />
      ) : (
        <TaskMoveMenu entry={entry} title={task.title} />
      )}
      <SubtaskTree workspaceId={place.workspaceId} task={task} />
    </li>
  );
}
