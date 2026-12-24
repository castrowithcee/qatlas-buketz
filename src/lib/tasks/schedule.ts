import { fromLocalTime, toLocalTime } from "./local-time";
import type { TaskDate } from "./rules";

/**
 * What moving a task does to the tasks that wait for it. Without database access, so client
 * components show the same result that the operation in reschedule.ts writes.
 *
 * A task is a bar from its planned day to its deadline, in whole days of one time zone, that of the
 * account. Without a planned date, and for a milestone, it begins on the day of its deadline. Without a
 * deadline there is no bar. Days are numbers here, counted from 1970-01-01.
 */

/**
 * What happens to the tasks that wait for the moved one. none: nothing. overlap: who would begin before
 * the end of what it waits for begins the day after. gap: all keep their distance.
 */
export const SCHEDULE_RULES = ["none", "overlap", "gap"] as const;
export type ScheduleRule = (typeof SCHEDULE_RULES)[number];

/** How many tasks may depend on a moved one, directly or through others. */
export const SCHEDULE_MAX_TASKS = 1000;

export type ScheduleOptions = {
  rule: ScheduleRule;
  /** Saturday and Sunday do not count, and no computed day falls on them. */
  skipWeekends: boolean;
  /** Of the account. */
  timeZone: string;
};

export type ScheduleDates = {
  planned: TaskDate | null;
  deadline: TaskDate | null;
};
export type ScheduledTask = ScheduleDates & {
  id: string;
  milestone: boolean;
  /** Whether the status has the category open. All others stay and are in nobody's way. */
  open: boolean;
  editable: boolean;
};
/** One task waits for another. */
export type ScheduleLink = { taskId: string; blockerId: string };

export type ScheduleConflict = ScheduleLink & {
  /**
   * overlap: the task begins on or before the last day of the blocker. not_editable: the rule would
   * have moved the task, but the account may not edit it.
   */
  reason: "overlap" | "not_editable";
};

export type Reschedule =
  | {
      status: "ok";
      /** Every task that gets other dates, the moved one first. */
      changes: { id: string; before: ScheduleDates; after: ScheduleDates }[];
      /** What remains between the changed tasks and their neighbours. */
      conflicts: ScheduleConflict[];
      /** The tasks that the rule makes others follow, also ones the account does not see. */
      followed: string[];
    }
  | { status: "invalid"; field: "planned" | "deadline"; message: string };

const DAY_MS = 86_400_000;
export const dayNumber = (date: string) =>
  Date.parse(`${date}T00:00:00Z`) / DAY_MS;
export const dateOfDay = (day: number) =>
  new Date(day * DAY_MS).toISOString().slice(0, 10);

// A week inside of what a TaskDate can hold: neither a time zone nor a skipped weekend leaves it.
const FIRST_DAY = dayNumber("0001-01-08");
const LAST_DAY = dayNumber("9999-12-24");
const inCalendar = (day: number) => day >= FIRST_DAY && day <= LAST_DAY;

const dayOf = (value: TaskDate, timeZone: string) =>
  dayNumber(
    "date" in value ? value.date : toLocalTime(value.at, timeZone).date,
  );

export type Bar = { start: number; end: number };

/** Null without a deadline. */
export function barOf(
  task: ScheduleDates & Pick<ScheduledTask, "milestone">,
  timeZone: string,
): Bar | null {
  if (!task.deadline) return null;
  const end = dayOf(task.deadline, timeZone);
  const start =
    task.planned && !task.milestone ? dayOf(task.planned, timeZone) : end;
  return { start, end };
}

/** The value on another day of the account. A time keeps what the clock shows in its own zone. */
export function moveToDay(
  value: TaskDate,
  day: number,
  timeZone: string,
): TaskDate {
  const date = dateOfDay(day);
  if ("date" in value) return { date };
  const shown = toLocalTime(value.at, timeZone);
  if (shown.date === date) return value;
  const instant = new Date(value.at);
  const rest = instant.getUTCSeconds() * 1000 + instant.getUTCMilliseconds();
  const at = (minute: string | null) =>
    new Date(Date.parse(minute!) + rest).toISOString();
  const own = toLocalTime(value.at, value.timeZone);
  const ownDay = dayNumber(own.date) + day - dayNumber(shown.date);
  // Zones change their clocks on different days, which can shift the day the account sees by one.
  for (const shift of [0, 1, -1]) {
    const minute = fromLocalTime(
      { date: dateOfDay(ownDay + shift), time: own.time },
      value.timeZone,
    );
    if (minute && toLocalTime(minute, timeZone).date === date) {
      return { at: at(minute), timeZone: value.timeZone };
    }
  }
  // Such a change can leave no such time on the day at all: then what the account reads stays.
  const minute = fromLocalTime({ date, time: shown.time }, timeZone);
  return { at: at(minute), timeZone: value.timeZone };
}

/** How days count, all of them or only those from Monday to Friday. */
type Calendar = {
  /** The first day from this one on that counts. */
  from: (day: number) => number;
  /** From the first counted day to the last. */
  length: (bar: Bar) => number;
  /** How far an end moved. */
  distance: (before: number, after: number) => number;
  add: (day: number, count: number) => number;
};

const EVERY_DAY: Calendar = {
  from: (day) => day,
  length: ({ start, end }) => Math.max(0, end - start),
  distance: (before, after) => after - before,
  add: (day, count) => day + count,
};

/** 0 for Monday: day 0 was a Thursday. */
const weekday = (day: number) => (((day + 3) % 7) + 7) % 7;
const nextWorkday = (day: number) =>
  weekday(day) > 4 ? day + 7 - weekday(day) : day;
const lastWorkday = (day: number) =>
  weekday(day) > 4 ? day + 4 - weekday(day) : day;
/** Workdays in order, so that counting years takes no loop. */
const workdayIndex = (workday: number) =>
  Math.floor((workday + 3) / 7) * 5 + weekday(workday);
const workdayAt = (index: number) =>
  Math.floor(index / 5) * 7 + (((index % 5) + 5) % 5) - 3;

const WORKDAYS: Calendar = {
  from: nextWorkday,
  length: ({ start, end }) =>
    Math.max(
      0,
      workdayIndex(lastWorkday(end)) - workdayIndex(nextWorkday(start)),
    ),
  distance: (before, after) =>
    workdayIndex(nextWorkday(after)) - workdayIndex(lastWorkday(before)),
  add: (day, count) => workdayAt(workdayIndex(nextWorkday(day)) + count),
};

const calendarOf = (skipWeekends: boolean) =>
  skipWeekends ? WORKDAYS : EVERY_DAY;

/** Whether both are times and in the wrong order, which days alone do not tell. */
const isTurned = ({ planned, deadline }: ScheduleDates) =>
  planned !== null &&
  deadline !== null &&
  "at" in planned &&
  "at" in deadline &&
  Date.parse(planned.at) > Date.parse(deadline.at);

const same = (a: ScheduleDates, b: ScheduleDates) =>
  JSON.stringify([a.planned, a.deadline]) ===
  JSON.stringify([b.planned, b.deadline]);

const datesOf = ({ planned, deadline }: ScheduleDates): ScheduleDates => ({
  planned,
  deadline,
});

/** The dates of a bar that begins on start and is as long as the one of the task. */
function place(
  task: ScheduledTask,
  bar: Bar,
  start: number,
  { skipWeekends, timeZone }: ScheduleOptions,
): ScheduleDates | null {
  const calendar = calendarOf(skipWeekends);
  const end = calendar.add(start, calendar.length(bar));
  if (!inCalendar(start) || !inCalendar(end)) return null;
  const deadline = moveToDay(task.deadline!, end, timeZone);
  if (!task.planned || task.milestone) {
    return { planned: task.planned, deadline };
  }
  const planned = moveToDay(task.planned, start, timeZone);
  // Skipped nights can leave the evening of the begin and the morning of the end on one day.
  return isTurned({ planned, deadline })
    ? { planned, deadline: moveToDay(deadline, calendar.add(end, 1), timeZone) }
    : { planned, deadline };
}

const refused = (
  field: "planned" | "deadline",
  message: string,
): Extract<Reschedule, { status: "invalid" }> => ({
  status: "invalid",
  field,
  message,
});

/**
 * The dates the moved task gets. With skipWeekends a day that changes moves on to the next workday,
 * and a bar that moves as a whole keeps its workdays.
 */
function settle(
  task: ScheduledTask,
  wanted: ScheduleDates,
  { skipWeekends, timeZone }: ScheduleOptions,
): { status: "ok"; dates: ScheduleDates } | ReturnType<typeof refused> {
  for (const field of ["planned", "deadline"] as const) {
    const value = wanted[field];
    if (value && !inCalendar(dayOf(value, timeZone))) {
      return refused(field, "The date is outside of the calendar.");
    }
  }
  const { planned, deadline } = wanted;
  const spans = planned !== null && deadline !== null && !task.milestone;
  const bar = barOf({ ...wanted, milestone: task.milestone }, timeZone);
  if (spans && (bar!.start > bar!.end || isTurned(wanted))) {
    return refused("planned", "The task would begin after its deadline.");
  }
  if (!skipWeekends) return { status: "ok", dates: wanted };

  const onWorkday = (value: TaskDate | null, before: TaskDate | null) => {
    if (!value) return value;
    const day = dayOf(value, timeZone);
    return before && dayOf(before, timeZone) === day
      ? value
      : moveToDay(value, nextWorkday(day), timeZone);
  };
  if (!spans) {
    return {
      status: "ok",
      dates: {
        planned: task.milestone ? planned : onWorkday(planned, task.planned),
        deadline: onWorkday(deadline, task.deadline),
      },
    };
  }
  const before = task.planned && barOf(task, timeZone);
  const start = onWorkday(planned, task.planned)!;
  const startDay = dayOf(start, timeZone);
  const shift = before ? bar!.start - before.start : 0;
  const endDay =
    before && shift !== 0 && shift === bar!.end - before.end
      ? WORKDAYS.add(startDay, WORKDAYS.length(before))
      : dayOf(onWorkday(deadline, task.deadline)!, timeZone);
  const dates = {
    planned: start,
    deadline: moveToDay(deadline, Math.max(startDay, endDay), timeZone),
  };
  if (isTurned(dates)) {
    dates.deadline = moveToDay(
      deadline,
      WORKDAYS.add(Math.max(startDay, endDay), 1),
      timeZone,
    );
  }
  return { status: "ok", dates };
}

function group<K extends keyof ScheduleLink>(links: ScheduleLink[], by: K) {
  const other = by === "taskId" ? "blockerId" : "taskId";
  const groups = new Map<string, string[]>();
  for (const link of links) {
    const ids = groups.get(link[by]);
    if (ids) ids.push(link[other]);
    else groups.set(link[by], [link[other]]);
  }
  return (id: string) => groups.get(id) ?? [];
}

/** The links whose task begins on or before the last day of what it waits for. */
export function findOverlaps(
  tasks: ScheduledTask[],
  links: ScheduleLink[],
  timeZone: string,
): ScheduleLink[] {
  const bars = new Map(
    tasks.flatMap((task) => {
      const bar = task.open ? barOf(task, timeZone) : null;
      return bar ? [[task.id, bar] as const] : [];
    }),
  );
  return links.filter(({ taskId, blockerId }) => {
    const bar = bars.get(taskId);
    const blocker = bars.get(blockerId);
    return bar && blocker && bar.start <= blocker.end;
  });
}

/**
 * Gives a task other dates and applies the rule to all that wait for it, directly or through others.
 * tasks and links are what the account sees. A task that stays, because it is done, has no deadline
 * or may not be edited, passes nothing on.
 */
export function reschedule(
  taskId: string,
  dates: Partial<ScheduleDates>,
  tasks: ScheduledTask[],
  links: ScheduleLink[],
  options: ScheduleOptions,
): Reschedule {
  const { rule, skipWeekends, timeZone } = options;
  const calendar = calendarOf(skipWeekends);
  const former = new Map(tasks.map((task) => [task.id, task]));
  const moved = former.get(taskId);
  if (!moved) throw new Error("The task to move is not among the tasks");
  const settled = settle(
    moved,
    {
      planned: dates.planned === undefined ? moved.planned : dates.planned,
      deadline: dates.deadline === undefined ? moved.deadline : dates.deadline,
    },
    options,
  );
  if (settled.status !== "ok") return settled;

  const current = new Map(former);
  current.set(taskId, { ...moved, ...settled.dates });
  const bars = new Map(
    tasks.map((task) => [task.id, barOf(task, timeZone)] as const),
  );
  const before = bars.get(taskId);
  const after = barOf(current.get(taskId)!, timeZone);
  bars.set(taskId, after);

  const waiting = group(links, "blockerId");
  const blockers = group(links, "taskId");
  /** Whether it has a place in time that others respect. */
  const counts = (id: string) => former.get(id)?.open && bars.get(id);
  const followed: string[] = [];
  const stuck: ScheduleLink[] = [];
  /** Names the tasks that would have to follow this one, but may not be edited. */
  const follow = (id: string, isDue: (next: string) => boolean) => {
    followed.push(id);
    for (const next of waiting(id)) {
      if (counts(next) && !former.get(next)!.editable && isDue(next)) {
        stuck.push({ taskId: next, blockerId: id });
      }
    }
  };
  /** Lets a task begin on another day. False when that is no date any more. */
  const move = (id: string, start: number) => {
    const task = former.get(id)!;
    const placed = place(task, bars.get(id)!, start, options);
    if (!placed) return false;
    const next = { ...task, ...placed };
    current.set(id, next);
    bars.set(id, barOf(next, timeZone));
    return true;
  };
  /** All that the rule may move, behind the moved task itself. */
  const reach = () => {
    const reached = new Set([taskId]);
    for (const id of reached) {
      for (const next of waiting(id)) {
        if (counts(next) && former.get(next)!.editable) reached.add(next);
      }
    }
    return reached;
  };

  const moveByGap = (distance: number) => {
    for (const id of reach()) {
      if (id !== taskId) {
        const start = calendar.add(bars.get(id)!.start, distance);
        if (!move(id, start)) return false;
      }
      follow(id, () => true);
    }
    return true;
  };

  const moveOverlapping = () => {
    const reached = reach();
    /** Whose end came later. An earlier one moves nobody. */
    const later = new Set([taskId]);
    const overlaps = (id: string, blocker: string) =>
      bars.get(id)!.start <= bars.get(blocker)!.end;
    // Each task has its turn once, after all it waits for. In a circle nobody would get one.
    const left = new Map(
      [...reached].map((id) => [
        id,
        blockers(id).filter((blocker) => reached.has(blocker)).length,
      ]),
    );
    const ready = [taskId];
    for (const id of ready) {
      const end = bars.get(id)!.end;
      if (
        id !== taskId &&
        blockers(id).some(
          (blocker) => later.has(blocker) && overlaps(id, blocker),
        )
      ) {
        const ends = blockers(id).flatMap((blocker) =>
          counts(blocker) ? bars.get(blocker)!.end : [],
        );
        if (!move(id, calendar.from(Math.max(...ends) + 1))) return false;
        if (bars.get(id)!.end > end) later.add(id);
      }
      if (later.has(id)) follow(id, (next) => overlaps(next, id));
      for (const next of waiting(id)) {
        if (!reached.has(next) || next === taskId) continue;
        left.set(next, left.get(next)! - 1);
        if (left.get(next) === 0) ready.push(next);
      }
    }
    return true;
  };

  let fits = true;
  if (moved.open && after && after.end !== before?.end) {
    if (rule === "gap" && before) {
      const distance = calendar.distance(before.end, after.end);
      if (distance !== 0) fits = moveByGap(distance);
    } else if (rule === "overlap" && (!before || after.end > before.end)) {
      fits = moveOverlapping();
    }
  }
  if (!fits) {
    return refused(
      "deadline",
      "A task that waits for this one would leave the calendar.",
    );
  }

  const changes = [...current.values()].flatMap((task) => {
    const old = former.get(task.id)!;
    return same(old, task)
      ? []
      : [{ id: task.id, before: datesOf(old), after: datesOf(task) }];
  });
  changes.sort((a, b) => Number(b.id === taskId) - Number(a.id === taskId));
  const touched = new Set([taskId, ...changes.map(({ id }) => id)]);
  const key = (link: ScheduleLink) => `${link.taskId} ${link.blockerId}`;
  const refusedLinks = new Set(stuck.map(key));
  const overlaps = findOverlaps(
    [...current.values()],
    links.filter(
      (link) => touched.has(link.taskId) || touched.has(link.blockerId),
    ),
    timeZone,
  );
  return {
    status: "ok",
    changes,
    conflicts: [
      ...stuck.map((link) => ({ ...link, reason: "not_editable" as const })),
      ...overlaps
        .filter((link) => !refusedLinks.has(key(link)))
        .map((link) => ({ ...link, reason: "overlap" as const })),
    ],
    followed,
  };
}
