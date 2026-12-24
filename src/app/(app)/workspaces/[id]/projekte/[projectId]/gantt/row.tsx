import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { StatusSign } from "@/app/_ui/status";
import { taskPath } from "@/lib/auth/routes";
import {
  canLeave,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import { statusOf } from "../aufgaben/task-facts";
import { SetDeadline, TaskItemMenu } from "../aufgaben/task-item-menu";
import { menuTaskOf } from "../aufgaben/task-menus";
import { deadlineText, shortDate } from "../aufgaben/values";
import type { ViewSource } from "../aufgaben/view-options";
import { isOverdue } from "../kalender/entry";
import { Bar } from "./bar";
import type { GanttRow } from "./data";
import type { Range } from "./scale";

/** What the names and everything that stands across the chart have in common. */
export const NAMES = "bg-bg sticky left-0 z-4 pl-4 md:pl-6";

/** Leaves its room to the name where large text has little of it. */
const SPARE = "shrink-0 @max-[18rem]:sr-only";

const quoted = (titles: string[]) =>
  titles.map((title) => `„${title}“`).join(" und ");

/** What the bar and its lines show, in words. */
function factsOf(
  { task, waitsFor, conflicts }: GanttRow,
  source: ViewSource & { timeZone: string },
): string {
  const { planned, deadline, statusCategory, milestone } = task;
  const textOf = (value: NonNullable<typeof planned>) =>
    deadlineText(value, statusCategory, new Date(), source.timeZone).text;
  return [
    milestone && "Meilenstein",
    task.projects && `Projekt: ${task.projects[0]!.name}`,
    !deadline
      ? "ohne Deadline"
      : planned && !milestone
        ? `${textOf(planned)} bis ${textOf(deadline)}`
        : `Deadline: ${textOf(deadline)}`,
    `Status: ${statusOf(task, source).name}`,
    isOverdue(task, source) && "überfällig",
    task.incomplete && "unvollständig",
    waitsFor.length > 0 && `wartet auf ${quoted(waitsFor)}`,
    conflicts.length > 0 &&
      `Konflikt: beginnt vor dem Ende von ${quoted(conflicts)}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** One task of the chart: its name, which stays while the days scroll, and its bar. */
export function Row({
  place,
  entry,
  row,
  source,
  project,
  range,
  todayAt,
}: {
  place: TaskPlace;
  /** See entryOf. */
  entry: string;
  row: GanttRow;
  source: ViewSource & { timeZone: string };
  /** The one of the group, when the groups are projects. */
  project?: string;
  range: Range;
  /** Today in days from the beginning of the chart. */
  todayAt: number;
}) {
  const { task, bar, elsewhere } = row;
  const { canEdit } = projectOf(place, task);
  const { mark } = statusOf(task, source);
  const facts = factsOf(row, source);
  const href = taskPath(place.workspaceId, projectIdOf(place, task), task.id);
  const isClosed = task.statusCategory !== "open";
  const hasMore = canEdit || canLeave(place, task, project);
  const others =
    elsewhere === 1
      ? "1 Abhängigkeit zu einer Aufgabe, die hier nicht gezeigt wird"
      : `${elsewhere} Abhängigkeiten zu Aufgaben, die hier nicht gezeigt werden`;
  const beside = "absolute top-1/2 -translate-y-1/2 text-xs";
  const today = { left: `calc(var(--day) * ${todayAt} + 0.25rem)` };
  return (
    <li
      data-gantt-row={entry}
      className="group/row flex h-10 w-max min-w-full max-md:h-12 pointer-coarse:h-12"
    >
      <div
        data-gantt-name
        data-drag-item={hasMore ? entry : undefined}
        data-drag-card={hasMore || undefined}
        className={`${NAMES} border-line group-hover/row:bg-raise flex w-(--name) shrink-0 items-center gap-2 border-r pr-1.5 text-sm max-md:gap-1.5 max-md:text-[0.8125rem] max-md:leading-4`}
      >
        <span className="border-rule pointer-events-none absolute inset-x-0 bottom-0 border-b" />
        {task.milestone ? (
          <Icon name="milestone" className={`${SPARE} size-4 fill-current`} />
        ) : (
          <StatusSign mark={mark} className={`${SPARE} size-4`} />
        )}
        <Link
          href={href}
          title={bar ? task.title : `${task.title}\n${facts}`}
          className={`after:outline-accent min-h-0 min-w-0 flex-1 outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 max-md:line-clamp-2 max-md:wrap-break-word max-md:hyphens-auto md:truncate ${isClosed ? "text-faint line-through" : ""}`}
        >
          {task.title}
          {!bar && <span className="sr-only">{`, ${facts}`}</span>}
        </Link>
        {elsewhere > 0 && (
          <span
            title={others}
            className={`${SPARE} text-muted relative z-1 inline-flex items-center gap-0.5 text-xs tabular-nums`}
          >
            <Icon name="link" className="size-3" />
            <span aria-hidden="true">{elsewhere}</span>
            <span className="sr-only">{others}</span>
          </span>
        )}
        {canEdit && (
          // Takes no room before it is needed. A finger holds the name instead.
          <span className="relative z-1 flex w-0 shrink-0 overflow-hidden group-focus-within/row:w-auto group-hover/row:w-auto has-aria-expanded:w-auto pointer-coarse:w-0 pointer-coarse:group-focus-within/row:w-auto">
            <TaskItemMenu entry={entry} task={menuTaskOf(place, task)} />
          </span>
        )}
      </div>
      <div className="border-rule relative w-[calc(var(--day)*var(--days))] shrink-0 border-b">
        {bar ? (
          <Bar
            entry={entry}
            bar={bar}
            range={range}
            id={task.id}
            title={task.title}
            isMilestone={task.milestone}
            mark={mark}
            isLate={isOverdue(task, source)}
            href={href}
            facts={facts}
            date={shortDate(task.deadline!, new Date(), source.timeZone)}
          />
        ) : canEdit ? (
          <SetDeadline
            entry={entry}
            task={menuTaskOf(place, task)}
            style={today}
            className={`${beside} border-control text-muted hover:text-fg hover:bg-raise bg-bg pointer-coarse:min-h-target z-2 flex min-h-6 scroll-ml-(--name) items-center gap-1 rounded-[0.375rem] border border-dashed px-2 whitespace-nowrap`}
          />
        ) : (
          <span
            aria-hidden="true"
            style={today}
            className={`${beside} bg-bg text-muted z-1 px-1 whitespace-nowrap`}
          >
            Ohne Deadline
          </span>
        )}
      </div>
    </li>
  );
}
