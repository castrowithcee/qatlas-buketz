import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { StatusSign } from "@/app/_ui/status";
import { Sign } from "@/app/_ui/symbol";
import { taskPath } from "@/lib/auth/routes";
import type { ListTask } from "../aufgaben/list-data";
import {
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import { knownTask, statusOf } from "../aufgaben/task-facts";
import { TaskItemMenu } from "../aufgaben/task-item-menu";
import { menuTaskOf } from "../aufgaben/task-menus";
import { deadlineText } from "../aufgaben/values";
import type { ViewSource } from "../aufgaben/view-options";

export const isOverdue = (task: ListTask, { timeZone }: ViewSource) =>
  task.deadline !== null &&
  deadlineText(task.deadline, task.statusCategory, new Date(), timeZone)
    .overdue;

/** One task in a day of the month: its name, which opens it. The mouse drags it anywhere. */
export function CalendarEntry({
  place,
  task,
  source,
  isOutside = false,
}: {
  place: TaskPlace;
  task: ListTask;
  source: ViewSource;
  /** Its day is in the month before or after and has a tint of its own. */
  isOutside?: boolean;
}) {
  const { canEdit } = projectOf(place, task);
  const { name, mark, color: statusColor } = statusOf(task, source);
  const entry = entryOf(task);
  const isClosed = task.statusCategory !== "open";
  const overdue = isOverdue(task, source);
  const project = task.projects?.[0];
  const color = source.projects?.find(({ id }) => id === project?.id)?.color;
  const due =
    task.deadline &&
    deadlineText(
      task.deadline,
      task.statusCategory,
      new Date(),
      source.timeZone,
    ).text;
  const facts = [
    project && `Projekt: ${project.name}`,
    `Status: ${name}`,
    // The day says all of a deadline without a time.
    task.deadline && "at" in task.deadline && `Deadline: ${due}`,
    overdue && "überfällig",
    task.incomplete && "unvollständig",
  ]
    .filter(Boolean)
    .join(", ");
  const sign = "size-3.5";
  return (
    <div
      data-drag-item={canEdit ? entry : undefined}
      data-drag-card={canEdit || undefined}
      className={`group/entry pointer-coarse:min-h-target relative flex h-[1.625rem] max-w-full min-w-0 shrink-0 items-center gap-1.5 rounded-[0.375rem] pr-1 pl-1.5 text-[0.8125rem] ${overdue ? "bg-negative-soft text-negative" : `hover:bg-hover ${isClosed ? "text-faint" : ""} ${isOutside ? "bg-bg" : "bg-raise"}`}`}
    >
      {task.milestone ? (
        <span data-tip="Meilenstein" className="text-accent flex shrink-0">
          <Icon name="milestone" className={sign} />
          <span className="sr-only">Meilenstein: </span>
        </span>
      ) : !project ? (
        <StatusSign mark={mark} color={statusColor} className={sign} />
      ) : (
        <Sign kind="project" id={project.id} color={color} className={sign} />
      )}
      <Link
        prefetch={false}
        href={taskPath(place.workspaceId, projectIdOf(place, task), task.id)}
        {...knownTask(place, task, source)}
        data-tip={`${task.title}\n${facts}`}
        className={`after:outline-accent min-h-0 min-w-0 flex-1 truncate outline-none after:absolute after:inset-0 after:rounded-[0.375rem] focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 ${isClosed ? "line-through" : ""}`}
      >
        {task.title}
        <span className="sr-only">{`, ${facts}`}</span>
      </Link>
      {canEdit && (
        // Takes no room before it is needed. A finger holds the entry instead.
        <span className="relative z-1 flex w-0 shrink-0 overflow-hidden group-focus-within/entry:w-auto group-hover/entry:w-auto has-aria-expanded:w-auto pointer-fine:[&_[data-task-menu]>button]:size-[22px]">
          <TaskItemMenu entry={entry} task={menuTaskOf(place, task)} />
        </span>
      )}
    </div>
  );
}

/** A task as a sign below its day, on a phone. The shape tells what the colour does. */
export function CalendarSign({
  task,
  source,
}: {
  task: ListTask;
  source: ViewSource;
}) {
  return (
    <i
      aria-hidden="true"
      className={`size-[0.3125rem] ${
        task.statusCategory !== "open"
          ? "border-control rounded-full border"
          : isOverdue(task, source)
            ? "bg-negative rotate-45"
            : "bg-accent rounded-full"
      }`}
    />
  );
}
