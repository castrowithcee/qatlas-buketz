import Link from "next/link";
import { DragHandle } from "@/app/_ui/drag";
import { IncompleteMark } from "@/app/_ui/incomplete";
import { MilestoneMark } from "@/app/_ui/milestone";
import { ShortId } from "@/app/_ui/short-id";
import { taskPath } from "@/lib/auth/routes";
import type { ListTask } from "./list-data";
import type { MoveChoice } from "./move-target";
import {
  canLeave,
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "./place";
import {
  checkPlace,
  rowClass,
  SubtaskArrow,
  SubtaskButton,
  SubtaskTree,
} from "./subtask-tree";
import { TaskCheck } from "./task-check";
import {
  checkedStatus,
  knownListTask,
  StatusFact,
  statusOf,
  TaskFacts,
} from "./task-facts";
import { TaskItemMenu } from "./task-item-menu";
import { menuTaskOf } from "./task-menus";
import { RowFacts, RowFold } from "./task-row-parts";
import { TaskSwipe } from "./task-swipe";
import type { ViewSource } from "./view-options";

/** One task of the list. All of the row opens it, only what it has is shown. */
export function TaskRow({
  place,
  task,
  source,
  project,
  showsStatus,
  moves,
}: {
  place: TaskPlace;
  task: ListTask;
  source: ViewSource;
  /** The one of the group, when the groups are projects. */
  project?: string;
  /** Left out it says its status unless that is the first one or its checkbox says it. */
  showsStatus?: boolean;
  /** Where the task can go; present while it can be moved within the list. */
  moves?: MoveChoice[];
}) {
  const { canEdit } = projectOf(place, task);
  const entry = entryOf(task, project);
  const canDrag = moves !== undefined || canLeave(place, task, project);
  const done = task.statusCategory === "done";
  const next = checkedStatus(task, source);
  const hasCheck = canEdit && next !== undefined;
  return (
    <li
      data-drag-item={canDrag ? entry : undefined}
      className="group border-rule relative border-t text-sm"
    >
      <RowFold>
        <div
          data-task-row
          data-drag-card={canDrag || undefined}
          className={rowClass}
        >
          {canDrag && (
            // In the margin of the page, beside the arrow.
            <DragHandle className="absolute inset-y-0 -left-4 w-3 opacity-0 group-hover:opacity-100 md:-left-6" />
          )}
          <SubtaskArrow task={task} />
          {hasCheck && (
            // The target is larger than the sign, which stands where the line begins.
            <span className={checkPlace}>
              <TaskCheck
                taskId={task.id}
                version={task.version}
                title={task.title}
                done={done}
                color={statusOf(task, source).color}
                nextStatus={next.id}
              />
            </span>
          )}
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="flex min-w-0 flex-1 basis-24 flex-wrap items-center gap-x-2">
              <span className="flex max-w-full min-w-0 items-baseline gap-x-1">
                <ShortId copy id={task.shortId} className="-ms-1.5 shrink-0" />
                <Link
                  prefetch={false}
                  href={taskPath(
                    place.workspaceId,
                    projectIdOf(place, task),
                    task.id,
                  )}
                  {...knownListTask(place, task, source)}
                  // It covers the row, also of somebody who cannot move the task.
                  draggable={false}
                  className="after:outline-accent flex max-w-full min-w-0 items-center outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2"
                >
                  <span
                    className={`min-w-0 wrap-anywhere ${done ? "text-faint line-through" : ""}`}
                  >
                    {task.incomplete && <IncompleteMark />}
                    {task.milestone && <MilestoneMark />}
                    {task.title}
                  </span>
                </Link>
              </span>
              <SubtaskButton task={task} />
            </span>
            <RowFacts>
              {(showsStatus ??
                (!(done && hasCheck) &&
                  statusOf(task, source).mark !== "open")) && (
                <StatusFact task={task} source={source} />
              )}
              <TaskFacts task={task} source={source} />
            </RowFacts>
          </div>
          {canEdit && (
            <span className="relative z-1 flex shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 has-aria-expanded:opacity-100 max-md:opacity-100 pointer-coarse:opacity-100">
              <TaskSwipe
                task={menuTaskOf(place, task)}
                next={next?.id}
                done={done}
              >
                <TaskItemMenu
                  entry={entry}
                  task={menuTaskOf(place, task)}
                  moves={moves}
                />
              </TaskSwipe>
            </span>
          )}
        </div>
        <SubtaskTree
          workspaceId={place.workspaceId}
          task={task}
          source={source}
        />
      </RowFold>
    </li>
  );
}
