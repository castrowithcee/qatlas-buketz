import { notFound } from "next/navigation";
import { AppPage } from "@/app/_ui/app-page";
import { requireSession } from "@/lib/auth/page";
import { myTasksPath } from "@/lib/auth/routes";
import { sessionActor } from "../projekte/[projectId]/project";
import { loadMyTasks, projectLabel } from "./data";
import { LiveTasks } from "./live-tasks";
import { NewMyTask } from "./new-my-task";

// Not an access barrier: a layout is not rendered again on navigation, every page checks itself.
export default async function MyTasksLayout({
  children,
  task,
  params,
}: {
  children: React.ReactNode;
  task: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id: workspaceId } = await params;
  await requireSession();
  const actor = await sessionActor();
  const loaded = actor && (await loadMyTasks(actor, workspaceId));
  if (!loaded) notFound();
  const editable = loaded.projects.flatMap((project) =>
    project.canEdit ? [{ id: project.id, name: projectLabel(project) }] : [],
  );
  return (
    <AppPage
      title="Meine Aufgaben"
      action={
        editable.length > 0 && (
          <NewMyTask workspaceId={workspaceId} projects={editable} />
        )
      }
    >
      <LiveTasks
        key={workspaceId}
        accountId={actor.accountId}
        workspaceId={workspaceId}
        projects={loaded.projects.map(
          ({ id, name, color, personalAreaId }) => ({
            id,
            name,
            color,
            personalAreaId,
          }),
        )}
        back={{
          href: myTasksPath(workspaceId),
          label: "Zu „Meine Aufgaben“",
        }}
        task={task}
      >
        {children}
      </LiveTasks>
    </AppPage>
  );
}
