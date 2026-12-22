import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getWorkspaceCatalogs } from "@/lib/catalogs";
import { getTaskView, listTasksPage, type Task } from "@/lib/tasks";
import { TaskList } from "./aufgaben/task-list";
import { TaskViewNav } from "./aufgaben/task-view-nav";
import { requireProject } from "./project";

export const metadata: Metadata = { title: "Projekt – Buketz" };

const TASKS_PER_PAGE = 50;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function ProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<{ aufgaben?: string | string[] }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);

  // Newest first. The id of the last task is all that this order needs to continue.
  const { aufgaben: after } = await searchParams;
  const tasks = await listTasksPage(actor, projectId, {
    filter: {},
    sort: "createdAt",
    descending: true,
    limit: TASKS_PER_PAGE,
    after:
      typeof after === "string" && UUID.test(after)
        ? { key: null, id: after }
        : null,
    fields: ["id", "title", "status", "statusCategory", "version", "blocked"],
  });
  const view = await getTaskView(actor, projectId, null);
  const data = await getWorkspaceCatalogs(actor, id);
  if (tasks.status !== "ok" || !view || !data) notFound();

  return (
    <>
      <TaskViewNav workspaceId={id} projectId={projectId} />
      <TaskList
        workspaceId={id}
        projectId={projectId}
        tasks={tasks.items as Task[]}
        nextCursor={tasks.next?.id ?? null}
        statuses={data.catalogs.statuses}
        canEdit={view.canEdit}
      />
    </>
  );
}
