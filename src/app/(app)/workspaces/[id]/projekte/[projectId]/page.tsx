import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { GANTT_SCALE_COOKIE } from "@/app/_ui/device-prefs";
import {
  MORE_PARAM,
  toSearchParams,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { projectPath } from "@/lib/auth/routes";
import { listMoveProjects } from "@/lib/tasks";
import { withParentLinks, withSubtasksBelow } from "./aufgaben/hierarchy-data";
import {
  loadTaskGroups,
  loadViewSource,
  presetPeople,
  withTaskPeople,
} from "./aufgaben/list-data";
import { TaskList } from "./aufgaben/task-list";
import type { TaskPlace } from "./aufgaben/place";
import { savedViewAction } from "./aufgaben/saved-view-actions";
import { loadSavedViews } from "./aufgaben/saved-view-data";
import { SavedViews } from "./aufgaben/saved-views";
import { Board } from "./board/board";
import { boardLanes } from "./board/lanes";
import { fieldLinks } from "../field-links";
import { GANTT_FIELDS, type GanttGroup } from "./gantt/data";
import { Gantt } from "./gantt/gantt";
import { scaleOf } from "./gantt/scale";
import { readShown } from "./kalender/address";
import { Calendar } from "./kalender/calendar";
import { loadCalendar, tasksOf } from "./kalender/data";
import { requireProject } from "./project";
import { TaskTable, type TableGroup } from "./tabelle/table";

export const metadata: Metadata = { title: "Projekt – Qatlas One" };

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
  const { quickAdd, sections } = loaded;
  const query = toSearchParams(await searchParams);
  const { source, ...saved } = await loadSavedViews(
    actor,
    id,
    projectId,
    loaded.source,
    query,
  );
  const { options } = saved;
  const more = query.getAll(MORE_PARAM);
  const path = projectPath(id, projectId);
  const moveProjects = await listMoveProjects(actor, id);
  /** The place and what adds tasks to it, with those whom new tasks can start with in these groups. */
  const placeOf = async (
    groups: Parameters<typeof presetPeople>[4],
    { group }: Pick<DisplayOptions, "group"> = options,
  ): Promise<{ place: TaskPlace; quickAdd: typeof quickAdd }> => {
    const members = quickAdd
      ? await presetPeople(
          actor,
          projectId,
          source,
          { ...options, group },
          groups,
        )
      : [];
    return {
      place: {
        workspaceId: id,
        path,
        projectId,
        projects: { [projectId]: { canEdit: quickAdd !== null, members } },
        moveProjects,
      },
      quickAdd: quickAdd && { ...quickAdd, people: members },
    };
  };
  const shared = { options, more };
  const views = {
    path,
    act: savedViewAction.bind(null, projectId),
    source,
    ...saved,
  };

  if (options.presentation === "board") {
    const shown = await loadTaskGroups(
      actor,
      id,
      projectId,
      source,
      { ...options, group: options.columns },
      more,
      true,
    );
    if (!shown) notFound();
    const { groups } = shown;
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
          {...await placeOf(groups, { group: options.columns })}
          source={shown.source}
          groups={await withParentLinks(actor, projectId, groups)}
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
          {...await placeOf([])}
          source={await withTaskPeople(actor, id, source, tasksOf(month))}
          month={{ ...month, chosen: chosen!, undated: undated! }}
          canEdit={quickAdd !== null}
        />
      </>
    );
  }

  if (options.presentation === "gantt") {
    const shown = await loadTaskGroups(
      actor,
      id,
      projectId,
      source,
      options,
      more,
      false,
      GANTT_FIELDS,
    );
    if (!shown) notFound();
    const { groups } = shown;
    return (
      <>
        <SavedViews {...views} />
        <Gantt
          {...shared}
          {...await placeOf(groups)}
          source={shown.source}
          groups={groups as GanttGroup[]}
          timeZone={await getTimeZone(actor)}
          scale={scaleOf((await cookies()).get(GANTT_SCALE_COOKIE)?.value)}
        />
      </>
    );
  }

  if (options.presentation === "table") {
    const shown = await loadTaskGroups(
      actor,
      id,
      projectId,
      source,
      options,
      more,
      false,
      ["type", "planned", "customFields", "hiddenFields"],
    );
    if (!shown) notFound();
    const { groups } = shown;
    return (
      <SavedViews
        {...views}
        fieldLinks={await fieldLinks(actor, id, projectId)}
      >
        <TaskTable
          {...shared}
          {...await placeOf(groups)}
          source={shown.source}
          groups={groups as TableGroup[]}
        />
      </SavedViews>
    );
  }

  const shown = await loadTaskGroups(
    actor,
    id,
    projectId,
    source,
    options,
    more,
  );
  if (!shown) notFound();
  const { groups } = shown;
  return (
    <>
      <SavedViews {...views} />
      <TaskList
        {...shared}
        {...await placeOf(groups)}
        source={shown.source}
        groups={await withSubtasksBelow(actor, projectId, groups)}
        sections={sections}
      />
    </>
  );
}
