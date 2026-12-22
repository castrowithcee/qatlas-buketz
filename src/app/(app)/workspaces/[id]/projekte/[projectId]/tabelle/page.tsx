import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { projectTablePath } from "@/lib/auth/routes";
import { loadTaskGroups, loadViewSource } from "../aufgaben/list-data";
import { loadSavedViews } from "../aufgaben/saved-view-data";
import { SavedViews } from "../aufgaben/saved-views";
import { TaskViewNav } from "../aufgaben/task-view-nav";
import {
  MORE_PARAM,
  readView,
  toSearchParams,
  viewQuery,
} from "../aufgaben/view-options";
import { requireProject } from "../project";
import { TaskTable, type TableGroup } from "./table";

export const metadata: Metadata = { title: "Tabelle – Buketz" };

export default async function TablePage({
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
  const { source, quickAdd, members } = loaded;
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
  const groups = await loadTaskGroups(
    actor,
    projectId,
    source,
    options,
    more,
    false,
    ["type", "planned", "customFields"],
  );
  if (!groups) notFound();

  return (
    <>
      <TaskViewNav
        workspaceId={id}
        projectId={projectId}
        current={projectTablePath}
        query={viewQuery(options)}
      />
      <SavedViews
        workspaceId={id}
        projectId={projectId}
        presentation="table"
        {...saved}
      />
      <TaskTable
        workspaceId={id}
        projectId={projectId}
        groups={groups as TableGroup[]}
        source={source}
        options={options}
        more={more}
        members={quickAdd && members}
      />
    </>
  );
}
