import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { GANTT_SCALE_COOKIE } from "@/app/_ui/device-prefs";
import { MORE_PARAM, toSearchParams } from "@/app/_ui/display-options";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { projectPath } from "@/lib/auth/routes";
import { listMoveProjects } from "@/lib/tasks";
import { withParentLinks, withSubtasksBelow } from "./aufgaben/hierarchy-data";
import { loadTaskGroups, loadViewSource } from "./aufgaben/list-data";
import { TaskList } from "./aufgaben/task-list";
import type { TaskPlace } from "./aufgaben/place";
import { savedViewAction } from "./aufgaben/saved-view-actions";
import { loadSavedViews } from "./aufgaben/saved-view-data";
import { SavedViews } from "./aufgaben/saved-views";
import { readView } from "./aufgaben/view-options";
import { Board } from "./board/board";
import { boardLanes } from "./board/lanes";
import { fieldLinks } from "../field-links";
import { GANTT_FIELDS, type GanttGroup } from "./gantt/data";
import { Gantt } from "./gantt/gantt";
import { scaleOf } from "./gantt/scale";
import { readShown } from "./kalender/address";
import { Calendar } from "./kalender/calendar";
import { loadCalendar } from "./kalender/data";
import { requireProject } from "./project";
import { TaskTable, type TableGroup } from "./tabelle/table";

export const metadata: Metadata = { title: "Projekt – Buketz" };

/** The tasks of the project, in the presentation the address or the open view asks for. */
export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  const loaded = await loadViewSource(actor, id, projectId);
  if (!loaded) notFound();
  const { source, quickAdd, sections, members } = loaded;
  const query = toSearchParams(await searchParams);
  const saved = await loadSavedViews(
    actor,
    id,
    projectId,
    source,
    readView(query, source),
  );
  const { options } = saved;
  const more = query.getAll(MORE_PARAM);
  const path = projectPath(id, projectId);
  const place: TaskPlace = {
    workspaceId: id,
    path,
    projectId,
    projects: { [projectId]: { canEdit: quickAdd !== null, members } },
    moveProjects: await listMoveProjects(actor, id),
  };
  const shared = { place, source, options, more };
  const views = {
    path,
    act: savedViewAction.bind(null, projectId),
    source,
    ...saved,
  };

  if (options.presentation === "board") {
    const groups = await loadTaskGroups(
      actor,
      projectId,
      source,
      { ...options, group: options.columns },
      more,
      true,
    );
    if (!groups) notFound();
    return (
      <>
        <SavedViews
          {...views}
          lanes={boardLanes(options, source, groups).map((lane) => ({
            key: lane.key,
            name: lane.group ? `${lane.name} (${lane.group.count})` : lane.name,
          }))}
        />
        <Board
          {...shared}
          groups={await withParentLinks(actor, projectId, groups)}
          quickAdd={quickAdd}
          sections={sections}
        />
      </>
    );
  }

  if (options.presentation === "calendar") {
    const timeZone = await getTimeZone(actor);
    const shown = readShown(query, timeZone);
    const month = await loadCalendar(
      actor,
      { projectId },
      source,
      options,
      shown,
      timeZone,
      more,
    );
    if (!month) notFound();
    const [chosen, undated] = await withSubtasksBelow(actor, projectId, [
      month.chosen,
      month.undated,
    ]);
    return (
      <>
        <SavedViews {...views} carried={shown.params.toString()} />
        <Calendar
          {...shared}
          month={{ ...month, chosen: chosen!, undated: undated! }}
          canEdit={quickAdd !== null}
          quickAdd={quickAdd}
        />
      </>
    );
  }

  if (options.presentation === "gantt") {
    const groups = await loadTaskGroups(
      actor,
      projectId,
      source,
      options,
      more,
      false,
      GANTT_FIELDS,
    );
    if (!groups) notFound();
    return (
      <>
        <SavedViews {...views} />
        <Gantt
          {...shared}
          groups={groups as GanttGroup[]}
          timeZone={await getTimeZone(actor)}
          scale={scaleOf((await cookies()).get(GANTT_SCALE_COOKIE)?.value)}
          quickAdd={quickAdd}
        />
      </>
    );
  }

  if (options.presentation === "table") {
    const groups = await loadTaskGroups(
      actor,
      projectId,
      source,
      options,
      more,
      false,
      ["type", "planned", "customFields", "hiddenFields"],
    );
    if (!groups) notFound();
    return (
      <SavedViews
        {...views}
        fieldLinks={await fieldLinks(actor, id, projectId)}
      >
        <TaskTable
          {...shared}
          groups={groups as TableGroup[]}
          quickAdd={quickAdd}
        />
      </SavedViews>
    );
  }

  const groups = await loadTaskGroups(actor, projectId, source, options, more);
  if (!groups) notFound();
  return (
    <>
      <SavedViews {...views} />
      <TaskList
        {...shared}
        groups={await withSubtasksBelow(actor, projectId, groups)}
        quickAdd={quickAdd}
        sections={sections}
      />
    </>
  );
}
