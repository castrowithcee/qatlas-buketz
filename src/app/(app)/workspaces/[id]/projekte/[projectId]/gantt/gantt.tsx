import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { NO_GROUP } from "@/app/_ui/display-options";
import { GroupTitle } from "@/app/_ui/group-title";
import { signOf } from "../aufgaben/group-sign";
import { NewTaskLink, NewTaskProvider } from "../aufgaben/new-task";
import { newTaskPlaces } from "../aufgaben/new-task-places";
import { NewTaskRows } from "../aufgaben/new-task-rows";
import { NoTasks } from "../aufgaben/no-tasks";
import {
  canEditAny,
  entryOf,
  statusProjects,
  type TaskPlace,
} from "../aufgaben/place";
import { ProjectMoves } from "../aufgaben/project-moves";
import { ScheduleProvider } from "../aufgaben/schedule";
import { StatusChangeProvider } from "../aufgaben/status-change";
import { TaskMenus } from "../aufgaben/task-menus";
import type { QuickAddOptions } from "../aufgaben/values";
import {
  moreQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import { Chart, type ChartBar } from "./chart";
import { chartOf, scheduleTasks, type GanttGroup } from "./data";
import { NAMES, Row } from "./row";
import type { Scale } from "./scale";

/** For what stands in the column of the names without being one: it may need more room. */
const WIDE = `${NAMES} border-line w-fit max-w-[100cqi] min-w-(--name) border-r pr-3`;
/** For a name that is being entered, with what is said about it. */
const ENTRY = `${NAMES} w-[min(100cqi,36rem)] pr-4 *:pl-0 empty:hidden`;

/** The tasks of a page on a time axis, from the planned day to the deadline. */
export function Gantt({
  place,
  groups,
  source: offered,
  options,
  more,
  timeZone,
  scale,
  quickAdd = null,
}: {
  place: TaskPlace;
  groups: GanttGroup[];
  source: ViewSource;
  options: ViewOptions;
  /** Group keys whose further pages are shown. */
  more: string[];
  /** Whose days they are. */
  timeZone: string;
  scale: Scale;
  /** Of the project of the page; null when tasks cannot be added here. */
  quickAdd?: QuickAddOptions | null;
}) {
  const source = { ...offered, timeZone };
  const byProject = options.group === "projekt";
  const filled = groups.filter(({ count }) => count > 0);
  const chart = chartOf(filled, byProject, timeZone);
  const { targets, fallback } = newTaskPlaces(
    place,
    filled,
    source,
    options,
    quickAdd,
  );
  const bars: Record<string, ChartBar> = {};
  for (const [entry, { bar, task }] of Object.entries(chart.rows)) {
    if (!bar) continue;
    const { at, length } = bar;
    bars[entry] = { at, length, milestone: task.milestone };
  }

  const content = filled.length > 0 && (
    <Chart
      range={chart.range}
      today={chart.today}
      scale={scale}
      bars={bars}
      lines={chart.lines}
      conflicts={chart.conflicts}
      weekends={options.skipWeekends ?? false}
      canEdit={canEditAny(place)}
    >
      {filled.map((group) => {
        const target = targets.find(({ key }) => key === group.key);
        const project = byProject ? group.key : undefined;
        return (
          <section key={group.key}>
            {options.group !== NO_GROUP && (
              <h3 className="border-rule flex min-h-10 border-b font-semibold">
                <span className={`${WIDE} flex items-center gap-2 py-1`}>
                  <GroupTitle
                    sign={signOf(source, options.group, group)}
                    name={group.name}
                    count={group.count}
                  />
                </span>
              </h3>
            )}
            {target && (
              <ul className={ENTRY}>
                <NewTaskRows group={group.key} atStart />
              </ul>
            )}
            <ul>
              {group.tasks.map((task) => {
                const entry = entryOf(task, project);
                return (
                  <Row
                    key={task.id}
                    place={place}
                    entry={entry}
                    row={chart.rows[entry]!}
                    source={source}
                    project={project}
                    range={chart.range}
                    todayAt={chart.today - chart.range.start}
                  />
                );
              })}
            </ul>
            {target && (
              <ul className={ENTRY}>
                <NewTaskRows group={group.key} atStart={false} />
              </ul>
            )}
            {group.more && (
              <div className={`${WIDE} py-2`}>
                <Link
                  href={place.path + moreQuery(options, more, group.key)}
                  scroll={false}
                  aria-label={`Weitere Aufgaben laden: ${group.name}`}
                  className={buttonClass()}
                >
                  Weitere laden
                </Link>
              </div>
            )}
            {target && (
              // The sign stands below those of the tasks.
              <div className={`${WIDE} *:-ml-2`}>
                <NewTaskLink target={target} />
              </div>
            )}
          </section>
        );
      })}
    </Chart>
  );

  return (
    <section data-wide className="flex min-w-0 flex-col gap-2">
      <h2 className="sr-only">Gantt</h2>
      {filled.length === 0 && (
        <NoTasks options={options} narrowed={place.projectId === null} />
      )}
      <ProjectMoves place={place} groups={filled} byProject={byProject}>
        <StatusChangeProvider projectId={statusProjects(place, filled)}>
          <ScheduleProvider
            workspaceId={place.workspaceId}
            tasks={scheduleTasks(place, chart.rows)}
            rule={options.rule ?? "none"}
            skipWeekends={options.skipWeekends ?? false}
            timeZone={timeZone}
          >
            <TaskMenus place={place} source={source}>
              {quickAdd ? (
                <NewTaskProvider
                  workspaceId={place.workspaceId}
                  projectId={place.projectId!}
                  options={quickAdd}
                  targets={targets}
                  fallback={fallback}
                  shown={filled.flatMap(({ tasks }) =>
                    tasks.map(({ id }) => id),
                  )}
                >
                  <ul className="empty:hidden">
                    <NewTaskRows group={null} />
                  </ul>
                  {targets.length === 0 && (
                    <NewTaskLink
                      target={{ key: "", name: "", presets: fallback }}
                    />
                  )}
                  {content}
                </NewTaskProvider>
              ) : (
                content
              )}
            </TaskMenus>
          </ScheduleProvider>
        </StatusChangeProvider>
      </ProjectMoves>
    </section>
  );
}
