import { AppPage } from "@/app/_ui/app-page";
import { LivePlace } from "@/app/_ui/live-place";
import { TabNav } from "@/app/_ui/tab-nav";
import { projectPath } from "@/lib/auth/routes";
import { PROJECT_AREAS } from "./areas";
import { TaskPane } from "./aufgaben/detail/task-pane";
import { UndoNotice } from "./einstellungen/papierkorb/undo-notice";
import { requireProject } from "./project";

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

  return (
    <LivePlace
      key={projectId}
      accountId={actor.accountId}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
    >
      <AppPage title={project.name}>
        {(project.roleName || project.archived) && (
          <p className="text-muted text-sm">
            {[
              project.roleName && `Deine Rolle: ${project.roleName}`,
              project.archived && "Das Projekt ist archiviert.",
            ]
              .filter(Boolean)
              .join(". ")}
          </p>
        )}
        <TabNav
          label="Projektbereiche"
          items={PROJECT_AREAS.map(({ title, path }) => ({
            title,
            href: path(id, projectId),
          }))}
        />
        {children}
      </AppPage>
      <TaskPane
        projectHref={projectPath(id, projectId)}
        name={project.name}
        color={project.color}
      >
        {task}
      </TaskPane>
      <UndoNotice projectId={projectId} />
    </LivePlace>
  );
}
