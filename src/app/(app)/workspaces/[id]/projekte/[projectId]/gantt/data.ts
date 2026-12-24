import type { Task, TaskField } from "@/lib/tasks";
import { dayNumber, todayIn } from "@/lib/tasks/calendar-days";
import {
  barOf,
  findOverlaps,
  type Bar,
  type ScheduleLink,
} from "@/lib/tasks/schedule";
import type { ListGroup, ListTask } from "../aufgaben/list-data";
import {
  entryOf,
  projectIdOf,
  projectOf,
  type TaskPlace,
} from "../aufgaben/place";
import type { ScheduleTask } from "../aufgaben/schedule-context";
import { fit, rangeOf, type Fitted, type Range } from "./scale";

/** What a Gantt chart reads of a task beside LIST_FIELDS. */
export const GANTT_FIELDS = [
  "planned",
  "blockedBy",
  "blocks",
  "hiddenDependencies",
] as const satisfies readonly TaskField[];
export type GanttTask = ListTask & Pick<Task, (typeof GANTT_FIELDS)[number]>;
export type GanttGroup = Omit<ListGroup, "tasks"> & { tasks: GanttTask[] };

export type GanttRow = {
  task: GanttTask;
  /** Null without a deadline. */
  bar: Fitted | null;
  /** Names of the open tasks in the chart that it waits for, as long as it is open itself. */
  waitsFor: string[];
  /** Those of them before whose end it begins. */
  conflicts: string[];
  /** How many dependencies lead to tasks that are not in the chart, seen by the account or not. */
  elsewhere: number;
};
/** Between two rows, by their entries. */
export type GanttLine = { from: string; to: string; isConflict: boolean };
export type GanttChart = {
  range: Range;
  today: number;
  /** By entry, see entryOf. */
  rows: Record<string, GanttRow>;
  lines: GanttLine[];
  /** How many tasks begin before the end of what they wait for, counted once for each of these. */
  conflicts: number;
};

const keyOf = ({ taskId, blockerId }: ScheduleLink) => `${taskId} ${blockerId}`;

/** The bars of the shown tasks and what lies between them, in the days of the account. */
export function chartOf(
  groups: Pick<GanttGroup, "key" | "tasks">[],
  /** Whether the groups are projects. A task then has a row under each of its own. */
  byProject: boolean,
  timeZone: string,
  now = new Date(),
): GanttChart {
  const today = dayNumber(todayIn(timeZone, now));
  const shown = groups.flatMap(({ key, tasks }) =>
    tasks.map((task) => ({
      task,
      group: key,
      entry: entryOf(task, byProject ? key : undefined),
    })),
  );
  const tasks = new Map(shown.map(({ task }) => [task.id, task]));
  const places = new Map<string, typeof shown>();
  for (const one of shown) {
    const same = places.get(one.task.id);
    if (same) same.push(one);
    else places.set(one.task.id, [one]);
  }
  const bars = new Map<string, Bar | null>(
    [...tasks].map(([id, task]) => [id, barOf(task, timeZone)]),
  );
  const range = rangeOf(
    [...bars.values()].filter((bar) => bar !== null),
    today,
  );

  const links = [...tasks.values()].flatMap((task) =>
    task.blockedBy
      .filter(({ id }) => tasks.has(id))
      .map(({ id }): ScheduleLink => ({ taskId: task.id, blockerId: id })),
  );
  const overlaps = findOverlaps(
    [...tasks.values()].map((task) => ({
      ...task,
      open: task.statusCategory === "open",
      editable: true,
    })),
    links,
    timeZone,
  );
  const conflicts = new Set(overlaps.map(keyOf));
  const isConflict = (task: GanttTask, blockerId: string) =>
    conflicts.has(keyOf({ taskId: task.id, blockerId }));

  const lines: GanttLine[] = [];
  const rows: GanttChart["rows"] = {};
  for (const { task, group, entry } of shown) {
    const bar = bars.get(task.id)!;
    const blockers = task.blockedBy.flatMap(({ id }) => tasks.get(id) ?? []);
    const others = [...task.blockedBy, ...task.blocks];
    const hidden = task.hiddenDependencies;
    rows[entry] = {
      task,
      bar: bar && fit(bar, range),
      waitsFor: blockers
        .filter((one) =>
          [task, one].every((it) => it.statusCategory === "open"),
        )
        .map(({ title }) => title),
      conflicts: blockers
        .filter(({ id }) => isConflict(task, id))
        .map(({ title }) => title),
      elsewhere:
        others.filter(({ id }) => !tasks.has(id)).length +
        hidden.blockedBy +
        hidden.blocks,
    };
    for (const { id } of blockers) {
      if (!bar || !bars.get(id)) continue;
      const found = places.get(id)!;
      const from = found.find((one) => one.group === group) ?? found[0]!;
      lines.push({
        from: from.entry,
        to: entry,
        isConflict: isConflict(task, id),
      });
    }
  }
  return { range, today, rows, lines, conflicts: conflicts.size };
}

/** The tasks of the chart as moving and connecting them needs them, by id. Names no other task. */
export function scheduleTasks(
  place: TaskPlace,
  rows: GanttChart["rows"],
): Record<string, ScheduleTask> {
  const shown = new Map(Object.values(rows).map(({ task }) => [task.id, task]));
  return Object.fromEntries(
    [...shown.values()].map((task) => {
      const { id, title, version, planned, deadline, milestone } = task;
      return [
        id,
        {
          id,
          title,
          version,
          planned,
          deadline,
          milestone,
          projectId: projectIdOf(place, task),
          canEdit: projectOf(place, task).canEdit,
          waitsFor: task.blockedBy.flatMap((one) =>
            shown.has(one.id) ? one.id : [],
          ),
          isAwaited: task.blocks.length + task.hiddenDependencies.blocks > 0,
        },
      ];
    }),
  );
}
