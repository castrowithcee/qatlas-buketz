import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ProjectExport } from "./export";
import { projectPath } from "@/lib/auth/routes";
import { withSubtasksBelow } from "./aufgaben/hierarchy-data";
import { loadTaskGroups, loadViewSource } from "./aufgaben/list-data";
import { TaskList } from "./aufgaben/task-list";
import { loadSavedViews } from "./aufgaben/saved-view-data";
import { SavedViews } from "./aufgaben/saved-views";
import { TaskViewNav } from "./aufgaben/task-view-nav";
import {
  MORE_PARAM,
  readView,
  toSearchParams,
  viewQuery,
} from "./aufgaben/view-options";
import { requireProject } from "./project";

export const metadata: Metadata = { title: "Projekt – Buketz" };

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
  const { source, quickAdd, sections } = loaded;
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
  const groups = await loadTaskGroups(actor, projectId, source, options, more);
  if (!groups) notFound();

  return (
    <>
      <TaskViewNav
        workspaceId={id}
        projectId={projectId}
        current={projectPath}
        query={viewQuery(options)}
      />
      <SavedViews
        workspaceId={id}
        projectId={projectId}
        presentation="list"
        {...saved}
      />
      <TaskList
        workspaceId={id}
        projectId={projectId}
        groups={await withSubtasksBelow(actor, projectId, groups)}
        source={source}
        options={options}
        more={more}
        quickAdd={quickAdd}
        sections={sections}
      />
      <ProjectExport projectId={projectId} />
    </>
  );
}
