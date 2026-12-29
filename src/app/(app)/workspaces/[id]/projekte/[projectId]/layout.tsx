import { PlacePage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { loadPersonalPlace } from "@/app/_ui/personal-place";
import { pageCreation } from "@/app/_ui/place-pages";
import { ShortIdProject } from "@/app/_ui/short-id";
import { TabNav } from "@/app/_ui/tab-nav";
import { projectPath } from "@/lib/auth/routes";
import { getPlaceChat } from "@/lib/chat";
import { ownProjects } from "../../../../own-workspaces";
import { PROJECT_AREAS } from "./areas";
import { TaskPane } from "./aufgaben/detail/task-pane";
import { loadViewSource } from "./aufgaben/list-data";
import { UndoNotice } from "./einstellungen/papierkorb/undo-notice";
import { requireProject } from "./project";
import { ProjectHeader } from "./project-header";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function ProjectLayout({
  children,
  task,
  params,
}: {
  children: React.ReactNode;
  task: React.ReactNode;
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  // For the main action; an archived project has none.
  const [loaded, pages, chat] = await Promise.all([
    loadViewSource(actor, id, projectId),
    pageCreation(actor, "project", projectId),
    getPlaceChat(actor, { kind: "project", id: projectId }),
  ]);
  const areaId = project.personalAreaId;
  const personal = areaId
    ? await loadPersonalPlace(
        actor,
        id,
        { id: projectId, areaId },
        await ownProjects(id),
      )
    : undefined;

  return (
    <LivePlace
      key={projectId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{
        kind: "project",
        id: projectId,
        inPersonalArea: areaId !== null,
      }}
    >
      <ShortIdProject hidden={project.hidesShortIds}>
        <PlacePage
          header={
            <ProjectHeader
              workspaceId={id}
              project={{
                id: projectId,
                name: project.name,
                version: project.version,
                archived: project.archived,
              }}
              // Who may see the sharing setting manages the project.
              canManage={project.sharing !== null}
              canAddPages={pages?.canCreate ?? false}
              personal={personal}
              quickAdd={
                loaded?.quickAdd && !project.archived
                  ? {
                      options: loaded.quickAdd,
                      sections: loaded.source.sections,
                    }
                  : null
              }
            />
          }
          tabs={
            <TabNav
              label="Projektbereiche"
              className="px-4 md:px-6"
              items={PROJECT_AREAS.filter(
                ({ isChat }) => !isChat || chat?.channel,
              ).map(({ title, path, icon }) => ({
                title,
                icon,
                href: path(id, projectId),
              }))}
            />
          }
        >
          {children}
        </PlacePage>
        <TaskPane
          projectHref={projectPath(id, projectId)}
          id={projectId}
          name={project.name}
          color={project.color}
        >
          {task}
        </TaskPane>
        <UndoNotice projectId={projectId} />
      </ShortIdProject>
    </LivePlace>
  );
}
