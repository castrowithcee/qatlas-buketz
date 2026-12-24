import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import {
  MORE_PARAM,
  toSearchParams,
  type DisplayOptions,
} from "@/app/_ui/display-options";
import { requireSession } from "@/lib/auth/page";
import { workspaceProjectsPath } from "@/lib/auth/routes";
import { listNewPlaceGroups } from "@/lib/groups";
import { listProjectViews } from "@/lib/views/projects";
import { currentActor, workspaceProjects } from "../../../own-workspaces";
import {
  loadProjectGroups,
  loadProjectSource,
  openProjectView,
  projectViewItems,
} from "./data";
import { fieldLinks } from "./field-links";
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

export const metadata: Metadata = { title: "Projekte – Buketz" };

/** The projects of the workspace that the account sees, as a table or a board. */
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
  const source = actor && data && (await loadProjectSource(actor, id));
  const views = source && (await listProjectViews(actor, id));
  if (!data || !source || !views) notFound();
  const { canCreate } = data;
  const choice = canCreate ? await listNewPlaceGroups(actor, id) : null;

  let content;
  if (data.projects.length === 0) {
    content = (
      <>
        <ProjectMessages />
        <NoProjects canCreate={canCreate} />
      </>
    );
  } else {
    const path = workspaceProjectsPath(id);
    const query = toSearchParams(await searchParams);
    const items = projectViewItems(views.items, path, source);
    const { options, unavailable } = openProjectView(
      readProjectView(query, source),
      items,
    );
    const more = query.getAll(MORE_PARAM);
    const board = options.presentation === "board";
    const groups = await loadProjectGroups(
      actor,
      id,
      source,
      board ? { ...options, group: options.columns } : options,
      more,
      {
        empty: board,
        members:
          !board &&
          shownColumns(source, options).some(({ id }) => id === "beteiligt"),
      },
    );
    if (!groups) notFound();
    const list = { workspaceId: id, path, groups, source, options, more };
    content = (
      <ProjectViews
        path={path}
        act={projectViewAction.bind(null, id)}
        source={source}
        options={options}
        items={items}
        unavailable={unavailable}
        canShare={views.canShare}
        fieldLinks={board ? undefined : await fieldLinks(actor, id)}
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
          <h2 className="sr-only">{board ? "Kanban" : "Tabelle"}</h2>
          <ProjectMessages />
          {groups.every(({ count }) => count === 0) && (
            <NothingShown path={path} options={options} />
          )}
          {board ? <ProjectBoard {...list} /> : <ProjectTable {...list} />}
        </section>
      </ProjectViews>
    );
  }

  return (
    <ProjectActions
      workspaceId={id}
      statuses={source.statuses.flatMap(({ id, name, active }) =>
        active ? [{ id, name }] : [],
      )}
    >
      <AppPage
        title="Projekte"
        action={canCreate && <NewProjectButton choice={choice} />}
      >
        <LiveProjects accountId={actor.accountId} workspaceId={id}>
          {content}
        </LiveProjects>
        {canCreate && (
          <noscript>
            <CreateProjectForm workspaceId={id} choice={choice} />
          </noscript>
        )}
      </AppPage>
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
