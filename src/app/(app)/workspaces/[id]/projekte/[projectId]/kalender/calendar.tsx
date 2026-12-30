import Link from "next/link";
import type { ReactNode } from "react";
import { buttonClass } from "@/app/_ui/button";
import { oneMore } from "@/app/_ui/display-options";
import { GroupTitle } from "@/app/_ui/group-title";
import { Icon } from "@/app/_ui/icons";
import { addMonths, monthOf } from "@/lib/tasks/calendar-days";
import type { ListTask } from "../aufgaben/list-data";
import { NewTaskProvider, type NewTaskTarget } from "../aufgaben/new-task";
import { newTaskPlaces } from "../aufgaben/new-task-places";
import {
  projectIdOf,
  projectOf,
  statusProjects,
  type TaskPlace,
} from "../aufgaben/place";
import { ProjectMoves } from "../aufgaben/project-moves";
import { StatusChangeProvider } from "../aufgaben/status-change";
import { statusOf } from "../aufgaben/task-facts";
import { TaskMenus } from "../aufgaben/task-menus";
import { TaskRow } from "../aufgaben/task-row";
import type { QuickAddOptions } from "../aufgaben/values";
import {
  viewQuery,
  type ViewOptions,
  type ViewSource,
} from "../aufgaben/view-options";
import {
  AddInPlace,
  AddInSheet,
  AddRow,
  AddSign,
  NewElsewhere,
  NewInList,
  NewInMonth,
} from "./add-task";
import { dayParams, longDay, monthName, monthParams } from "./address";
import { tasksOf, UNDATED, type CalendarMonth } from "./data";
import { DeadlineArea, type DatedTask } from "./deadline-area";
import { CalendarEntry, CalendarSign } from "./entry";
import { DayButton, MonthDays, MoreOfDay } from "./month-days";
import {
  OtherDates,
  OtherDatesNotice,
  OtherDatesSwitch,
  OtherDayEntries,
  OtherDayList,
  OtherDaySign,
} from "./other-dates";

const WEEKDAYS = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

const tasksText = (count: number) =>
  count === 0
    ? "keine Aufgaben"
    : count === 1
      ? "1 Aufgabe"
      : `${count} Aufgaben`;

/**
 * The tasks of a page by their deadline: a month with the names of the tasks, or on a phone with
 * their signs and the list of one day below it.
 */
export function Calendar({
  place,
  month,
  source: offered,
  options,
  more,
  canEdit,
  quickAdd = null,
  addTo = [],
}: {
  place: TaskPlace;
  month: CalendarMonth;
  source: ViewSource;
  options: ViewOptions;
  /** Days, or UNDATED, whose further pages are shown. */
  more: string[];
  /** Whether the account may change tasks in any project of the page. */
  canEdit: boolean;
  /** Of the project of the page; null when tasks cannot be added here. */
  quickAdd?: QuickAddOptions | null;
  /** Over several projects those that a task can be added to. */
  addTo?: { id: string; name: string }[];
}) {
  const { shown, days, chosen, undated, timeZone } = month;
  const { workspaceId, projectId } = place;
  const source = { ...offered, timeZone };
  const hrefOf = (params: URLSearchParams) =>
    place.path + viewQuery(options, params);
  const months = {
    previous: hrefOf(monthParams(addMonths(shown.month, -1))),
    next: hrefOf(monthParams(addMonths(shown.month, 1))),
    today: hrefOf(new URLSearchParams()),
  };
  const moreHref = (key: string) =>
    hrefOf(new URLSearchParams([...shown.params, ...oneMore(more, key)]));

  const all = tasksOf(month);
  const dated: Record<string, DatedTask> = {};
  const keep = (list: string, tasks: ListTask[]) => {
    for (const task of tasks) {
      if (!projectOf(place, task).canEdit) continue;
      const { id, version } = task;
      dated[id] = { projectId: projectIdOf(place, task), version, list };
    }
  };
  for (const { day, tasks } of days) keep(day, tasks);
  keep(shown.day, chosen.tasks);
  keep(UNDATED, undated.tasks);

  const list = (key: string, { tasks, count }: typeof chosen) => (
    <>
      <ul className="-ml-4 pl-4">
        {tasks.map((task) => (
          <TaskRow
            key={task.id}
            place={place}
            task={task}
            source={source}
            moves={projectOf(place, task).canEdit ? [] : undefined}
          />
        ))}
        {quickAdd && <NewInList list={key} shown={tasks.map(({ id }) => id)} />}
      </ul>
      {count > tasks.length && (
        <Link
          href={moreHref(key)}
          scroll={false}
          prefetch={false}
          className={`${buttonClass()} self-start`}
        >
          {count - tasks.length} weitere laden
        </Link>
      )}
    </>
  );

  const content = (
    <DeadlineArea
      workspaceId={workspaceId}
      canMove={canEdit}
      tasks={dated}
      undated={UNDATED}
      className="flex min-w-0 flex-col gap-3"
    >
      <MonthDays
        workspaceId={workspaceId}
        projectId={projectId}
        query={viewQuery(options)}
        chosen={shown.day}
        days={Object.fromEntries(
          days.map(({ day, count, tasks }) => [
            day,
            {
              count,
              tasks: tasks.map((task) => ({
                id: task.id,
                title: task.title,
                mark: statusOf(task, source).mark,
                color: statusOf(task, source).color,
                projectId: projectIdOf(place, task),
              })),
            },
          ]),
        )}
        previous={months.previous}
        next={months.next}
        className="min-w-0"
      >
        <div
          aria-hidden="true"
          className="md:border-line text-faint grid grid-cols-7 text-xs md:border-l"
        >
          {WEEKDAYS.map((name) => (
            <span
              key={name}
              className="md:border-line py-1 max-md:text-center md:border-b md:px-2"
            >
              {name}
            </span>
          ))}
        </div>
        <p id="kalender-tasten" className="sr-only">
          Mit den Pfeiltasten wechselst du den Tag.
        </p>
        <ul
          aria-label={`Tage im ${monthName(`${shown.month}-01`)}`}
          aria-describedby="kalender-tasten"
          className="md:border-line grid grid-cols-7 md:auto-rows-[minmax(6.75rem,auto)] md:border-l"
        >
          {days.map(({ day, count, tasks }) => {
            const isOutside = monthOf(day) !== shown.month;
            const isToday = day === shown.today;
            const name = longDay(day);
            return (
              <li
                key={day}
                data-day={day}
                data-drag-list={canEdit ? day : undefined}
                data-drag-whole={canEdit || undefined}
                className={`group/day md:border-line flex min-w-0 flex-col md:gap-[3px] md:border-r md:border-b md:p-1 ${isOutside ? "md:bg-raise" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <DayButton
                    day={day}
                    label={`${name}, ${tasksText(count)}${isToday ? ", heute" : ""}`}
                    isToday={isToday}
                    isChosen={day === shown.day}
                    isOutside={isOutside}
                    href={hrefOf(dayParams(day))}
                  >
                    {tasks.map((task) => (
                      <CalendarSign key={task.id} task={task} source={source} />
                    ))}
                    <OtherDaySign day={day} />
                  </DayButton>
                  <div className="flex max-md:hidden">
                    <AddSign day={day} label={`Aufgabe am ${name} anlegen`} />
                  </div>
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-[3px] max-md:hidden">
                  {quickAdd && <NewInMonth list={day} />}
                  {tasks.map((task) => (
                    <CalendarEntry
                      key={task.id}
                      place={place}
                      task={task}
                      source={source}
                      isOutside={isOutside}
                    />
                  ))}
                  {count > tasks.length && (
                    <MoreOfDay
                      day={day}
                      count={count - tasks.length}
                      label={`${count - tasks.length} weitere am ${name}`}
                    />
                  )}
                  <OtherDayEntries day={day} />
                </div>
              </li>
            );
          })}
        </ul>
      </MonthDays>

      <section
        aria-label="Ohne Deadline"
        data-drag-list={canEdit ? UNDATED : undefined}
        data-drag-whole={canEdit || undefined}
        className="border-control rounded-box flex min-h-11 flex-wrap items-center gap-2 border border-dashed px-2.5 py-2 text-sm max-md:hidden [&>*]:max-w-[min(100%,16.25rem)]"
      >
        <h3 className="text-muted">Ohne Deadline</h3>
        {undated.tasks.map((task) => (
          <CalendarEntry
            key={task.id}
            place={place}
            task={task}
            source={source}
          />
        ))}
        {quickAdd && <NewInMonth list={UNDATED} />}
        {undated.count === 0 && (
          <p className="text-muted max-w-full!">
            {canEdit
              ? "Keine. Zieh eine Aufgabe hierher, um ihre Deadline zu entfernen."
              : "Keine."}
          </p>
        )}
        {undated.count > undated.tasks.length && (
          <Link
            href={moreHref(UNDATED)}
            scroll={false}
            prefetch={false}
            aria-label={`${undated.count - undated.tasks.length} weitere ohne Deadline laden`}
            className={`${buttonClass("quiet")} text-xs`}
          >
            {undated.count - undated.tasks.length} weitere laden
          </Link>
        )}
      </section>

      <section className="flex min-w-0 flex-col md:hidden">
        <h3 className="py-1.5 font-semibold" aria-live="polite">
          {longDay(shown.day)}
        </h3>
        {chosen.count === 0 && (
          <p className="text-muted border-rule border-t py-1.5 text-sm">
            Nichts fällig.
          </p>
        )}
        {list(shown.day, chosen)}
        <OtherDayList day={shown.day} />
        <AddRow
          list={shown.day}
          label={`Aufgabe am ${longDay(shown.day)} anlegen`}
        />
      </section>
      {(canEdit || undated.count > 0) && (
        <section
          data-drag-list={canEdit ? UNDATED : undefined}
          data-drag-whole={canEdit || undefined}
          className="flex min-w-0 flex-col md:hidden"
        >
          <h3 className="py-1.5 font-semibold">
            <GroupTitle name="Ohne Deadline" count={undated.count} />
          </h3>
          {undated.count === 0 && (
            <p className="text-muted border-rule border-t py-1.5 text-sm">
              Keine.
            </p>
          )}
          {list(UNDATED, undated)}
        </section>
      )}
    </DeadlineArea>
  );

  let adding: ReactNode = content;
  if (quickAdd) {
    const { fallback } = newTaskPlaces(place, [], source, options, quickAdd);
    // First what the main action of the page opens.
    const targets: NewTaskTarget[] = [
      { key: UNDATED, name: "Ohne Deadline", presets: fallback },
      ...days.map(({ day }) => ({
        key: day,
        name: longDay(day),
        presets: { ...fallback, "deadline.date": day },
      })),
    ];
    adding = (
      <NewTaskProvider
        workspaceId={workspaceId}
        projectId={projectId!}
        options={quickAdd}
        targets={targets}
        fallback={fallback}
        shown={[...days, undated].flatMap(({ tasks }) =>
          tasks.map(({ id }) => id),
        )}
      >
        <NewElsewhere
          others={days.flatMap(({ day }) => (day === shown.day ? [] : [day]))}
        />
        <AddInPlace targets={targets}>{content}</AddInPlace>
      </NewTaskProvider>
    );
  } else if (addTo.length > 0) {
    adding = (
      <AddInSheet workspaceId={workspaceId} projects={addTo} undated={UNDATED}>
        {content}
      </AddInSheet>
    );
  }

  return (
    <OtherDates from={days[0]!.day} to={days.at(-1)!.day}>
      <section data-wide className="flex min-w-0 flex-col gap-2">
        <h2 className="sr-only">Kalender</h2>
        <div className="flex flex-wrap items-center gap-1">
          <h3
            aria-live="polite"
            className="mr-2 text-base font-semibold md:min-w-[8.5rem]"
          >
            {monthName(`${shown.month}-01`)}
          </h3>
          <div className="flex gap-1">
            <PageLink
              href={months.previous}
              label="Voriger Monat"
              turn="rotate-90"
            />
            <PageLink
              href={months.next}
              label="Nächster Monat"
              turn="-rotate-90"
            />
          </div>
          <Link
            href={months.today}
            replace
            scroll={false}
            prefetch={false}
            className={`${buttonClass()} text-[0.8125rem] max-md:ml-auto`}
          >
            Heute
          </Link>
          <OtherDatesSwitch />
        </div>
        <OtherDatesNotice />
        <ProjectMoves
          place={place}
          groups={[{ value: null, tasks: all }]}
          byProject={false}
        >
          <StatusChangeProvider
            projectId={statusProjects(place, [{ tasks: all }])}
          >
            <TaskMenus place={place} source={source}>
              {adding}
            </TaskMenus>
          </StatusChangeProvider>
        </ProjectMoves>
      </section>
    </OtherDates>
  );
}

function PageLink({
  href,
  label,
  turn,
}: {
  href: string;
  label: string;
  /** The way the sign points. */
  turn: string;
}) {
  return (
    <Link
      href={href}
      replace
      scroll={false}
      prefetch={false}
      aria-label={label}
      data-tip={label}
      className={buttonClass("quiet", "square")}
    >
      <Icon name="chevron" className={`size-4 ${turn}`} />
    </Link>
  );
}
