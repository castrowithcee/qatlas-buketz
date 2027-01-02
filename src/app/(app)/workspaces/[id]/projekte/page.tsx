import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { GANTT_SCALE_COOKIE } from "@/app/_ui/device-prefs";
import {
  MORE_PARAM,
  toSearchParams,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { getTimeZone } from "@/lib/accounts/time-zone";
import { PlaceTemplates } from "@/app/_ui/templates/use-place-button";
import { requireSession } from "@/lib/auth/page";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { getNewProjectLists } from "@/lib/catalogs/lists";
import { listNewPlaceGroups } from "@/lib/groups";
import { listProjectMilestones } from "@/lib/projects";
import { listProjectViews } from "@/lib/views/projects";
import { getWorkspaceBegin } from "@/lib/workspaces";
import { currentActor, workspaceProjects } from "../../../own-workspaces";
import {
  loadProjectGroups,
  loadProjectSource,
  openProjectView,
  projectViewItems,
  withPeopleOf,
} from "./data";
import { BeginWorkspace } from "./begin-workspace";
import { scaleOf } from "./[projectId]/gantt/scale";
import { fieldLinks } from "./field-links";
import { ProjectGantt } from "./gantt/project-gantt";
import { LiveProjects } from "./live-projects";
import { ProjectActions } from "./project-actions";
import { ProjectBoard } from "./project-board";
import {
  NewProjectButton,
  NoProjects,
  ProjectMessages,
} from "./project-controls";
import { CreateProjectForm } from "./project-forms";
import { ProjectTable, shownColumns } from "./project-table";
import { ProjectViews } from "./project-views";
import { projectViewAction } from "./view-actions";
import { readProjectView, withArchived, withoutFilters } from "./view-options";

/** More of them would only cover the bar of their project. */
const MILESTONES_PER_PROJECT = 20;

export const metadata: Metadata = { title: "Projekte – Qatlas One" };

/** The projects of the workspace that the account sees, as a table, a board or a Gantt chart. */
export default async function ProjectsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  await requireSession();
  const actor = await currentActor();
  // Without membership in the workspace the page does not exist for this account.
  const data = await workspaceProjects(id);
  const offered = actor && data && (await loadProjectSource(actor, id));
  const views = offered && (await listProjectViews(actor, id));
  if (!data || !offered || !views) notFound();
  const { canCreate } = data;
  const choice = canCreate ? await listNewPlaceGroups(actor, id) : null;
  const lists = canCreate ? await getNewProjectLists(actor, id) : null;
  const begin = await getWorkspaceBegin(actor, id);

  let content;
  if (data.projects.length === 0) {
    content = (
      <>
        <ProjectMessages />
        <NoProjects canCreate={canCreate} isTold={!!begin} />
      </>
    );
  } else {
    const path = workspaceProjectsPath(id);
    const query = toSearchParams(await searchParams);
    const source = await withPeopleOf(actor, offered, [
      query,
      ...views.items.map(({ options }) => options.filters),
    ]);
    const items = projectViewItems(views.items, path, source);
    const { options, unavailable } = openProjectView(
      readProjectView(query, source),
      items,
    );
    const more = query.getAll(MORE_PARAM);
    const board = options.presentation === "board";
    const gantt = options.presentation === "gantt";
    const found = await loadProjectGroups(
      actor,
      id,
      source,
      board ? { ...options, group: options.columns } : options,
      more,
      {
        empty: board,
        members:
          !board &&
          !gantt &&
          shownColumns(source, options).some(({ id }) => id === "beteiligt"),
        datedFirst: gantt,
      },
    );
    if (!found) notFound();
    const { groups } = found;
    const list = { workspaceId: id, path, ...found, options, more };
    let shown;
    if (board) shown = <ProjectBoard {...list} />;
    else if (gantt) {
      const timeZone = await getTimeZone(actor);
      const ids = groups.flatMap(({ projects }) =>
        projects.map((project) => project.id),
      );
      shown = (
        <ProjectGantt
          {...list}
          milestones={await listProjectMilestones(actor, ids, {
            timeZone,
            perProject: MILESTONES_PER_PROJECT,
          })}
          timeZone={timeZone}
          scale={scaleOf((await cookies()).get(GANTT_SCALE_COOKIE)?.value)}
        />
      );
    } else shown = <ProjectTable {...list} />;
    content = (
      <ProjectViews
        path={path}
        act={projectViewAction.bind(null, id)}
        source={source}
        options={options}
        items={items}
        unavailable={unavailable}
        canShare={views.canShare}
        fieldLinks={board || gantt ? undefined : await fieldLinks(actor, id)}
        lanes={
          board
            ? groups.map(({ key, name, count }) => ({
                key,
                name: `${name} (${count})`,
              }))
            : undefined
        }
      >
        <section
          data-wide
          data-projects
          tabIndex={-1}
          className="flex min-w-0 flex-col gap-2"
        >
          <h2 className="sr-only">
            {board ? "Kanban" : gantt ? "Gantt" : "Tabelle"}
          </h2>
          <ProjectMessages />
          {groups.every(({ count }) => count === 0) && (
            <NothingShown path={path} options={options} />
          )}
          {shown}
        </section>
      </ProjectViews>
    );
  }

  return (
    <ProjectActions
      workspaceId={id}
      statuses={offered.statuses.flatMap(({ id, name, active }) =>
        active ? [{ id, name }] : [],
      )}
    >
      <PlaceTemplates workspaceId={id} kind="project">
        <AppPage
          title="Projekte"
          action={
            canCreate && <NewProjectButton choice={choice} lists={lists} />
          }
        >
          <LiveProjects accountId={actor.accountId} workspaceId={id}>
            {begin && <BeginWorkspace workspaceId={id} begin={begin} />}
            {content}
          </LiveProjects>
          {canCreate && (
            <noscript>
              <CreateProjectForm
                workspaceId={id}
                choice={choice}
                lists={lists}
              />
            </noscript>
          )}
        </AppPage>
      </PlaceTemplates>
    </ProjectActions>
  );
}

/** Archived projects are left out by default, everything else only by a filter. */
function NothingShown({
  path,
  options,
}: {
  path: string;
  options: DisplayOptions;
}) {
  const filtered = Object.keys(options.filters).length > 0;
  return (
    <p className="text-muted flex flex-wrap items-center gap-x-2 text-sm">
      {filtered
        ? "Kein Projekt passt zum Filter."
        : "Alle deine Projekte hier sind archiviert."}
      <Link
        href={
          path + (filtered ? withoutFilters(options) : withArchived(options))
        }
        replace
        scroll={false}
        className="min-h-target inline-flex items-center underline"
      >
        {filtered ? "Filter entfernen" : "Archivierte einblenden"}
      </Link>
    </p>
  );
}
