import { PlacePage } from "@/app/_ui/app-page";
import { loadAreaRules } from "@/app/_ui/inspection/area-rules-data";
import { LivePlace } from "@/app/_ui/live-place";
import { pageCreation } from "@/app/_ui/place-pages";
import { TabNav } from "@/app/_ui/tab-nav";
import {
  personalPath,
  projectPath,
  workspacePersonalPath,
} from "@/lib/auth/routes";
import { getPersonal } from "@/lib/personal";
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
  const [loaded, pages] = await Promise.all([
    loadViewSource(actor, id, projectId),
    pageCreation(actor, "project", projectId),
  ]);
  const areaId = project.personalAreaId;
  let personal;
  if (areaId) {
    const [listed, area] = await Promise.all([
      ownProjects(id),
      getPersonal(actor, areaId),
    ]);
    const owner = [...(listed?.own ?? []), ...(listed?.shared ?? [])].find(
      (one) => one.id === projectId.toLowerCase(),
    )?.owner;
    const own = owner?.id === actor.accountId;
    const ownerName = owner?.name ?? "Gelöschtes Konto";
    personal = {
      // Whoever is invited into the project alone does not see the area.
      href: area ? personalPath(id, areaId) : workspacePersonalPath(id),
      own,
      ownerName,
      rules: await loadAreaRules(actor, id, own ? null : ownerName),
    };
  }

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
            items={PROJECT_AREAS.map(({ title, path, icon }) => ({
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
    </LivePlace>
  );
}
