import type { Actor } from "@/lib/auth/actor";
import { listCalendar, type CalendarPlace, type TaskField } from "@/lib/tasks";
import { monthDays } from "@/lib/tasks/calendar-days";
import { LIST_FIELDS, type ListTask } from "../aufgaben/list-data";
import {
  taskQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import type { Shown } from "./address";

/** What a day shows before it says how many more there are. */
export const PER_DAY = 3;
const PER_PAGE = 50;
/** The key of the tasks without a deadline, beside the days. */
export const UNDATED = "ohne";

type Part = { count: number; tasks: ListTask[] };
export type CalendarMonth = {
  shown: Shown;
  timeZone: string;
  /** Every day of the weeks the month touches. */
  days: (Part & { day: string })[];
  /** The tasks of the chosen day, for the list on a phone. */
  chosen: Part;
  undated: Part;
};

/** What of the tasks a list below the month reads, one more page per occurrence of key in more. */
const limitOf = (more: string[], key: string) =>
  PER_PAGE * (1 + more.filter((one) => one === key).length);

const fieldsOf = (place: CalendarPlace): readonly TaskField[] =>
  "projectId" in place ? LIST_FIELDS : [...LIST_FIELDS, "projects"];

/** Null when the place is gone. `prepare` completes the tasks of each part. */
export async function loadCalendar(
  actor: Actor,
  place: CalendarPlace,
  source: ViewSource,
  options: ViewOptions,
  shown: Shown,
  timeZone: string,
  more: string[],
  prepare: (tasks: ListTask[]) => ListTask[] = (tasks) => tasks,
): Promise<CalendarMonth | null> {
  const days = monthDays(shown.month);
  const result = await listCalendar(actor, place, {
    ...taskQuery(options, source),
    from: days[0]!,
    to: days.at(-1)!,
    timeZone,
    perDay: PER_DAY,
    chosen: { day: shown.day, limit: limitOf(more, shown.day) },
    undated: limitOf(more, UNDATED),
    fields: fieldsOf(place),
  });
  if (result.status !== "ok") return null;
  const partOf = (day: string | null): Part => {
    const found = result.days.find((one) => one.day === day);
    return {
      count: found?.count ?? 0,
      tasks: prepare((found?.tasks ?? []) as ListTask[]),
    };
  };
  return {
    shown,
    timeZone,
    days: days.map((day) => {
      const { count, tasks } = partOf(day);
      return { day, count, tasks: tasks.slice(0, PER_DAY) };
    }),
    chosen: partOf(shown.day),
    undated: partOf(null),
  };
}

/** One day alone, one page more than `first`. */
export async function loadDay(
  actor: Actor,
  place: CalendarPlace,
  source: ViewSource,
  options: ViewOptions,
  day: string,
  timeZone: string,
  first: number,
): Promise<Part | null> {
  const result = await listCalendar(actor, place, {
    ...taskQuery(options, source),
    from: day,
    to: day,
    timeZone,
    perDay: first + PER_PAGE,
    undated: 0,
    fields: fieldsOf(place),
  });
  if (result.status !== "ok") return null;
  const [found] = result.days;
  return {
    count: found?.count ?? 0,
    tasks: (found?.tasks ?? []) as ListTask[],
  };
}

/** All tasks of the month that are shown, each of them once. */
export const tasksOf = ({ days, chosen, undated }: CalendarMonth) => [
  ...new Map(
    [...days, chosen, undated].flatMap(({ tasks }) =>
      tasks.map((task) => [task.id, task] as const),
    ),
  ).values(),
];
