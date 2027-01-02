import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { GANTT_SCALE_COOKIE } from "@/app/_ui/device-prefs";
import { MORE_PARAM, toSearchParams } from "@/app/_ui/display-options";
import { EmptyState } from "@/app/_ui/empty-state";
import { ignoredNotes } from "@/app/_ui/saved-view";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { requireSession } from "@/lib/auth/page";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { listMyViews } from "@/lib/views/my-tasks";
import { fieldLinks } from "../projekte/field-links";
import { sessionActor } from "../projekte/[projectId]/project";
import {
  withParentLinks,
  withSubtasksBelow,
} from "../projekte/[projectId]/aufgaben/hierarchy-data";
import {
  withPeopleOf,
  withTaskPeople,
} from "../projekte/[projectId]/aufgaben/list-data";
import { SavedViews } from "../projekte/[projectId]/aufgaben/saved-views";
import { TaskList } from "../projekte/[projectId]/aufgaben/task-list";
import {
  filterGroups,
  unknownFilters,
} from "../projekte/[projectId]/aufgaben/view-options";
import { Board } from "../projekte/[projectId]/board/board";
import { boardLanes } from "../projekte/[projectId]/board/lanes";
import {
  GANTT_FIELDS,
  type GanttGroup,
} from "../projekte/[projectId]/gantt/data";
import { Gantt } from "../projekte/[projectId]/gantt/gantt";
import { scaleOf } from "../projekte/[projectId]/gantt/scale";
import { readShown } from "../projekte/[projectId]/kalender/address";
import { Calendar } from "../projekte/[projectId]/kalender/calendar";
import { loadCalendar, tasksOf } from "../projekte/[projectId]/kalender/data";
import {
  TaskTable,
  type TableGroup,
} from "../projekte/[projectId]/tabelle/table";
import { myViewAction } from "./actions";
import {
  hasTasks,
  loadMyTaskGroups,
  loadMyTasks,
  myViewItems,
  openDisplay,
  placeOf,
  placeOwnTasks,
} from "./data";

export const metadata: Metadata = { title: "Meine Aufgaben – Qatlas One" };

/** The tasks assigned to the account, of all projects of the workspace. */
export default async function MyTasksPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await sessionActor();
  const loaded = actor && (await loadMyTasks(actor, id));
  const views = loaded && (await listMyViews(actor, id));
  if (!loaded || !views) notFound();
  const { place } = loaded;

  if (!(await hasTasks(actor, id))) {
    return (
      <EmptyState
        title="Dir ist noch keine Aufgabe zugewiesen"
        action={
          <Link href={workspaceProjectsPath(id)} className={buttonClass()}>
            Zu den Projekten
          </Link>
        }
      >
        {loaded.projects.some(({ canEdit }) => canEdit)
          ? "Lege eine Aufgabe für dich an oder weise dir in einem Projekt eine zu."
          : "Hier steht, was dir jemand in einem Projekt zuweist."}
      </EmptyState>
    );
  }

  const query = toSearchParams(await searchParams);
  const source = await withPeopleOf(actor, loaded.source, [
    query,
    ...views.map(({ options }) => options.filters),
  ]);
  const own = { ...loaded, source };
  const items = myViewItems(views, place.path, source);
  const options = openDisplay(query, items, source);
  const more = query.getAll(MORE_PARAM);
  // The links of the hierarchy only prefer this project, so any one reads all of them at once.
  const anyProject = loaded.projects[0]?.id ?? "";
  const shared = { place, source, options, more };
  const bar = {
    path: place.path,
    act: myViewAction.bind(null, id),
    source,
    options,
    items: items.map(({ item }) => item),
    unavailable: false,
    ignored: ignoredNotes(unknownFilters(query, source), filterGroups(source)),
    canShare: false,
    allTasks: false,
  };

  let content;
  if (options.presentation === "board") {
    const found = await loadMyTaskGroups(
      actor,
      own,
      { ...options, group: options.columns },
      more,
      true,
    );
    if (!found) notFound();
    const { groups } = found;
    content = (
      <>
        <SavedViews
          {...bar}
          lanes={boardLanes(options, source, groups).map((lane) => ({
            key: lane.key,
            name: lane.group ? `${lane.name} (${lane.group.count})` : lane.name,
          }))}
        />
        <Board
          {...shared}
          place={placeOf(place, groups)}
          source={found.source}
          groups={await withParentLinks(actor, anyProject, groups)}
        />
      </>
    );
  } else if (options.presentation === "calendar") {
    const timeZone = await getTimeZone(actor);
    const shown = readShown(query, timeZone);
    const month = await loadCalendar(
      actor,
      { workspaceId: id },
      source,
      options,
      shown,
      timeZone,
      more,
      (tasks) => placeOwnTasks(tasks, loaded.projects),
    );
    if (!month) notFound();
    const [chosen, undated] = await withSubtasksBelow(actor, anyProject, [
      month.chosen,
      month.undated,
    ]);
    const addTo = loaded.projects.filter(({ canEdit }) => canEdit);
    content = (
      <>
        <SavedViews {...bar} carried={shown.params.toString()} />
        <Calendar
          {...shared}
          place={placeOf(place, [{ tasks: tasksOf(month) }])}
          source={await withTaskPeople(actor, id, source, tasksOf(month))}
          month={{ ...month, chosen: chosen!, undated: undated! }}
          canEdit={addTo.length > 0}
          addTo={addTo.map(({ id, name }) => ({ id, name }))}
        />
      </>
    );
  } else if (options.presentation === "gantt") {
    const found = await loadMyTaskGroups(
      actor,
      own,
      options,
      more,
      false,
      GANTT_FIELDS,
    );
    if (!found) notFound();
    const { groups } = found;
    content = (
      <>
        <SavedViews {...bar} />
        <Gantt
          {...shared}
          place={placeOf(place, groups)}
          source={found.source}
          groups={groups as GanttGroup[]}
          timeZone={await getTimeZone(actor)}
          scale={scaleOf((await cookies()).get(GANTT_SCALE_COOKIE)?.value)}
        />
      </>
    );
  } else {
    const table = options.presentation === "table";
    const found = await loadMyTaskGroups(
      actor,
      own,
      options,
      more,
      false,
      table ? ["type", "planned", "customFields"] : [],
    );
    if (!found) notFound();
    const { groups } = found;
    const named = {
      ...shared,
      place: placeOf(place, groups),
      source: found.source,
    };
    content = table ? (
      <SavedViews {...bar} fieldLinks={await fieldLinks(actor, id)}>
        <TaskTable {...named} groups={groups as TableGroup[]} />
      </SavedViews>
    ) : (
      <>
        <SavedViews {...bar} />
        <TaskList
          {...named}
          groups={await withSubtasksBelow(actor, anyProject, groups)}
        />
      </>
    );
  }
  return content;
}
