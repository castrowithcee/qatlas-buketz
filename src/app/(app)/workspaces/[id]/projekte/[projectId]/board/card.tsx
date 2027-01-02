import Link from "next/link";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { ShortId } from "@/app/_ui/short-id";
import { Status } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import type { ListTask } from "../aufgaben/list-data";
import type { MoveChoice } from "../aufgaben/move-target";
import {
  canLeave,
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import { ParentHint } from "../aufgaben/subtask-info";
import { knownListTask, statusOf, TaskFacts } from "../aufgaben/task-facts";
import { TaskItemMenu } from "../aufgaben/task-item-menu";
import { menuTaskOf } from "../aufgaben/task-menus";
import type { ViewSource } from "../aufgaben/view-options";

/** One task of the board. All of the card opens it, and the mouse drags it anywhere. */
export function TaskCard({
  place,
  task,
  source,
  showsStatus,
  project,
  moves,
}: {
  place: TaskPlace;
  task: ListTask;
  source: ViewSource;
  /** Left out it says its status unless that is the first one. */
  showsStatus?: boolean;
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
      data-drag-card={canDrag || undefined}
      className="group/card border-line bg-bg rounded-box hover:border-control relative flex flex-col border text-sm"
    >
      <Link
        prefetch={false}
        href={taskPath(workspaceId, projectIdOf(place, task), task.id)}
        {...knownListTask(place, task, source)}
        className="flex min-w-0 flex-1 flex-col gap-2 px-3 py-2.5"
      >
        <ShortId id={task.shortId} className="-mb-1.5 block" />
        <span
          className={`font-[550] break-words ${canEdit ? "pe-7 pointer-coarse:pe-9" : ""}`}
        >
          {task.incomplete && <IncompleteMark />}
          {task.milestone && <MilestoneMark />}
          {task.title}
        </span>
        <span className="text-muted flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[0.8125rem] empty:hidden">
          {(showsStatus ?? statusOf(task, source).mark !== "open") && (
            <Status {...statusOf(task, source)} />
          )}
          <TaskFacts task={task} source={source} card />
        </span>
      </Link>
      {(task.parent || task.hiddenParent) && (
        <div className="text-muted px-3 pb-1.5">
          <ParentHint
            compact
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
        <span className="absolute end-1 top-1 flex opacity-0 group-focus-within/card:opacity-100 group-hover/card:opacity-100 has-aria-expanded:opacity-100 pointer-coarse:opacity-100">
          <TaskItemMenu
            entry={entry}
            task={menuTaskOf(place, task)}
            moves={moves}
          />
        </span>
      )}
    </li>
  );
}
