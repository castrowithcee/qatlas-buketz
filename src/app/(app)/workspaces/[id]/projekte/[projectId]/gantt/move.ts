import { dateOfDay, moveToDay, weekday } from "@/lib/tasks/calendar-days";
import {
  barOf,
  inCalendar,
  reschedule,
  type ScheduleDates,
  type ScheduleOptions,
} from "@/lib/tasks/schedule";

/** What of a bar is moved. */
export type Part = "all" | "start" | "end";
/** A task with a deadline, as it is shown. */
export type Movable = ScheduleDates & { id: string; milestone: boolean };
type Days = Pick<ScheduleOptions, "skipWeekends" | "timeZone">;

/**
 * The dates of a task once its bar or one end of it moved by so many days, as the server settles them.
 * An end goes no further than to the other one. Null: the task cannot lie there.
 */
export function movedDates(
  task: Movable,
  part: Part,
  days: number,
  { skipWeekends, timeZone }: Days,
): ScheduleDates | null {
  const { id, planned, deadline, milestone } = task;
  const bar = barOf(task, timeZone);
  if (!bar || !deadline) return null;
  const isWhole = part === "all" || milestone;
  const start = isWhole
    ? bar.start + days
    : part === "start"
      ? Math.min(bar.start + days, Math.max(bar.start, bar.end))
      : bar.start;
  const end = isWhole
    ? bar.end + days
    : part === "end"
      ? Math.max(bar.end + days, Math.min(bar.start, bar.end))
      : bar.end;
  if (!inCalendar(start) || !inCalendar(end)) return null;
  const wanted: ScheduleDates = {
    planned: milestone
      ? planned
      : planned
        ? moveToDay(planned, start, timeZone)
        : // The deadline alone is a day. Pulling at one of its ends makes it a span.
          start === end
          ? null
          : { date: dateOfDay(start) },
    deadline: moveToDay(deadline, end, timeZone),
  };
  const settled = reschedule(
    id,
    wanted,
    [{ ...task, open: true, editable: true }],
    [],
    { rule: "none", skipWeekends, timeZone },
  );
  if (settled.status !== "ok") return null;
  return settled.changes[0]?.after ?? { planned, deadline };
}

/** How far a key moves it: to the next day, over a skipped weekend also backward. */
export function stepOf(
  task: Movable,
  part: Part,
  direction: 1 | -1,
  { skipWeekends, timeZone }: Days,
): number {
  const bar = barOf(task, timeZone)!;
  const from = part === "end" ? bar.end : bar.start;
  let days: number = direction;
  // Forward the weekend is left by itself.
  while (skipWeekends && direction < 0 && weekday(from + days) > 4) days -= 1;
  return days;
}
