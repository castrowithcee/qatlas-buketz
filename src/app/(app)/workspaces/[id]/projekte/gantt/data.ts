import type { OverviewProject, ProjectMilestone } from "@/lib/projects";
import { dayNumber, todayIn } from "@/lib/tasks/calendar-days";
import { barOf, type ScheduleDates } from "@/lib/tasks/schedule";
import type { ScheduleTask } from "../[projectId]/aufgaben/schedule-context";
import {
  fit,
  rangeOf,
  type Fitted,
  type Range,
} from "../[projectId]/gantt/scale";
import { rowOf } from "../project-table";

/** The projects of the overview as a Gantt chart, whose parts are those of the tasks. */

export type ProjectBar = {
  project: OverviewProject;
  /** Null without a target date. */
  bar: Fitted | null;
  /** The milestones the chart reaches, `at` in days from its beginning. */
  milestones: { title: string; day: string; at: number }[];
};
export type ProjectChart = {
  range: Range;
  today: number;
  /** By project. */
  rows: Record<string, ProjectBar>;
};

const dateOf = (day: string | null) => (day ? { date: day } : null);
export const datesOf = ({
  startDate,
  targetDate,
}: Pick<OverviewProject, "startDate" | "targetDate">): ScheduleDates => ({
  planned: dateOf(startDate),
  deadline: dateOf(targetDate),
});

export function projectChart(
  projects: OverviewProject[],
  milestones: ProjectMilestone[],
  timeZone: string,
  now = new Date(),
): ProjectChart {
  const today = dayNumber(todayIn(timeZone, now));
  const bars = projects.map((project) =>
    barOf({ ...datesOf(project), milestone: false }, timeZone),
  );
  const dated = new Set(
    projects.filter((_, at) => bars[at]).map(({ id }) => id),
  );
  const shown = milestones
    .filter(({ projectId }) => dated.has(projectId))
    .map((one) => ({ ...one, number: dayNumber(one.day) }));
  const range = rangeOf(
    [
      ...bars.filter((bar) => bar !== null),
      ...shown.map(({ number }) => ({ start: number, end: number })),
    ],
    today,
  );
  const rows: ProjectChart["rows"] = {};
  projects.forEach((project, index) => {
    const bar = bars[index]!;
    rows[project.id] = {
      project,
      bar: bar && fit(bar, range),
      milestones: shown.flatMap(({ projectId, title, day, number }) => {
        const at = number - range.start;
        return projectId === project.id && at >= 0 && at < range.length
          ? { title, day, at }
          : [];
      }),
    };
  });
  return { range, today, rows };
}

/** What moving the bars needs of the projects, by id. */
export const scheduleProjects = (
  projects: OverviewProject[],
): Record<string, ScheduleTask> =>
  Object.fromEntries(
    projects.map((project) => [
      project.id,
      {
        id: project.id,
        title: project.name,
        version: project.version,
        ...datesOf(project),
        milestone: false,
        projectId: project.id,
        canEdit: rowOf(project).canManage,
        waitsFor: [],
        isAwaited: false,
      },
    ]),
  );
