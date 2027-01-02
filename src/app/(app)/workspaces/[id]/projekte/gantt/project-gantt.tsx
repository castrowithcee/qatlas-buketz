import Link from "next/link";
import { buttonClass } from "@/app/_ui/button";
import { COLOR_VALUES } from "@/app/_ui/color";
import { NO_GROUP } from "@/app/_ui/display-options";
import { GroupTitle } from "@/app/_ui/group-title";
import { projectPath } from "@/lib/auth/routes";
import type { ProjectMilestone } from "@/lib/projects";
import { isTargetOverdue } from "@/lib/projects/overview-rules";
import { shortDate } from "../[projectId]/aufgaben/values";
import { Bar } from "../[projectId]/gantt/bar";
import { Chart, type ChartBar } from "../[projectId]/gantt/chart";
import {
  atToday,
  NAME_LINK,
  NAME_MENU,
  NO_DATES,
  RowFrame,
  SET_DATES,
  WIDE,
} from "../[projectId]/gantt/row";
import type { Range, Scale } from "../[projectId]/gantt/scale";
import { NewProjectField, ProjectMenu, ProjectName } from "../project-controls";
import { ProjectSign } from "../project-facts";
import { rowOf, type ProjectListProps } from "../project-table";
import { moreProjectsQuery, type ProjectSource } from "../view-options";
import { projectChart, scheduleProjects, type ProjectBar } from "./data";
import { ProjectSchedule, SetPeriod } from "./project-schedule";

const day = (date: string) => date.split("-").reverse().join(".");

/** What the bar shows, in words. */
function factsOf({ project, milestones }: ProjectBar, status: string) {
  const { startDate, targetDate, progress, archived } = project;
  return [
    !targetDate
      ? startDate
        ? `Beginn: ${day(startDate)}, ohne Zieltermin`
        : "ohne Zeitraum"
      : startDate
        ? `${day(startDate)} bis ${day(targetDate)}`
        : `Zieltermin: ${day(targetDate)}`,
    `Status: ${status}`,
    progress.total === 0
      ? "keine Aufgaben"
      : `${progress.done} von ${progress.total} erledigt`,
    isTargetOverdue(targetDate) && "überfällig",
    archived && "archiviert",
    milestones.length > 0 &&
      `Meilensteine: ${milestones.map((one) => `${one.title} am ${day(one.day)}`).join(", ")}`,
  ]
    .filter(Boolean)
    .join(", ");
}

function Row({
  workspaceId,
  row,
  source,
  range,
  todayAt,
}: {
  workspaceId: string;
  row: ProjectBar;
  source: ProjectSource;
  range: Range;
  /** Today in days from the beginning of the chart. */
  todayAt: number;
}) {
  const { project, bar, milestones } = row;
  const { id, name, color, progress, targetDate, archived } = project;
  const own = rowOf(project);
  const href = projectPath(workspaceId, id);
  const status = source.statuses.find((one) => one.id === project.statusId);
  const facts = factsOf(row, status?.name ?? "ohne");
  return (
    <RowFrame
      entry={id}
      hasMenu
      name={
        <>
          <span className="shrink-0 @max-[18rem]:sr-only">
            <ProjectSign project={project} />
          </span>
          <ProjectName id={id}>
            <Link
              prefetch={false}
              href={href}
              data-tip={bar ? name : `${name}\n${facts}`}
              className={`${NAME_LINK} ${archived ? "text-faint" : ""}`}
            >
              {name}
              {!bar && <span className="sr-only">{`, ${facts}`}</span>}
            </Link>
          </ProjectName>
          <span data-drag-menu className={NAME_MENU}>
            <ProjectMenu project={own} />
          </span>
        </>
      }
    >
      {bar ? (
        <>
          <Bar
            entry={id}
            bar={bar}
            range={range}
            id={id}
            title={name}
            mark="open"
            color={color ? COLOR_VALUES[color] : "var(--control)"}
            share={progress.total === 0 ? 0 : progress.done / progress.total}
            isLate={isTargetOverdue(targetDate)}
            href={href}
            facts={facts}
            date={shortDate({ date: targetDate! })}
          >
            {status && <span className="text-muted">{`· ${status.name}`}</span>}
          </Bar>
          {milestones.map(({ title, day: date, at }, index) => (
            <i
              key={index}
              aria-hidden="true"
              data-gantt-milestone
              data-tip={`${title}, ${day(date)}`}
              style={{ left: `calc(var(--day) * ${at + 0.5})` }}
              className="bg-fg border-bg pointer-events-none absolute top-1/2 z-3 size-2.5 -translate-1/2 rotate-45 rounded-[0.125rem] border"
            />
          ))}
        </>
      ) : own.canManage ? (
        <SetPeriod
          project={own}
          className={SET_DATES}
          style={atToday(todayAt)}
        />
      ) : (
        <span aria-hidden="true" className={NO_DATES} style={atToday(todayAt)}>
          Ohne Zeitraum
        </span>
      )}
    </RowFrame>
  );
}

/** The projects of a page on a time axis, from their beginning to the target date. */
export function ProjectGantt({
  workspaceId,
  path,
  groups,
  source,
  options,
  more,
  milestones,
  timeZone,
  scale,
}: ProjectListProps & {
  milestones: ProjectMilestone[];
  /** Whose today it is. */
  timeZone: string;
  scale: Scale;
}) {
  const projects = groups.flatMap((group) => group.projects);
  const chart = projectChart(projects, milestones, timeZone);
  const schedule = scheduleProjects(projects);
  const bars: Record<string, ChartBar> = {};
  for (const [id, { bar }] of Object.entries(chart.rows)) {
    if (bar) bars[id] = { at: bar.at, length: bar.length, milestone: false };
  }
  const skipWeekends = options.skipWeekends ?? false;
  return (
    <>
      <NewProjectField />
      {projects.length > 0 && (
        <ProjectSchedule
          projects={schedule}
          skipWeekends={skipWeekends}
          timeZone={timeZone}
        >
          <Chart
            range={chart.range}
            today={chart.today}
            scale={scale}
            bars={bars}
            lines={NO_LINES}
            conflicts={0}
            weekends={skipWeekends}
            canEdit={Object.values(schedule).some(({ canEdit }) => canEdit)}
          >
            {groups.map((group) => (
              <section key={group.key}>
                {options.group !== NO_GROUP && (
                  <h3 className="border-rule flex min-h-10 border-b font-semibold">
                    <span className={`${WIDE} flex items-center gap-2 py-1`}>
                      <GroupTitle name={group.name} count={group.count} />
                    </span>
                  </h3>
                )}
                <ul>
                  {group.projects.map(({ id }) => (
                    <Row
                      key={id}
                      workspaceId={workspaceId}
                      row={chart.rows[id]!}
                      source={source}
                      range={chart.range}
                      todayAt={chart.today - chart.range.start}
                    />
                  ))}
                </ul>
                {group.more && (
                  <div className={`${WIDE} py-2`}>
                    <Link
                      href={path + moreProjectsQuery(options, more, group.key)}
                      scroll={false}
                      aria-label={`Weitere Projekte anzeigen: ${group.name}`}
                      className={buttonClass()}
                    >
                      Weitere anzeigen
                    </Link>
                  </div>
                )}
              </section>
            ))}
          </Chart>
        </ProjectSchedule>
      )}
    </>
  );
}

const NO_LINES: [] = [];
