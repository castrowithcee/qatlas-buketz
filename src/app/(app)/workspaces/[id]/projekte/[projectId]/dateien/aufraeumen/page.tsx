import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { CleanupPage } from "@/app/_ui/files/cleanup-page";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Aufräumen – Qatlas One" };

export default async function CleanupInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <CleanupPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId, name: project.name }}
      query={toSearchParams(await searchParams)}
    />
  );
}
