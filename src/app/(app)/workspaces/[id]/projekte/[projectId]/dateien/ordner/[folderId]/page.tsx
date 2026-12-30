import type { Metadata } from "next";
import { toSearchParams } from "@/app/_ui/display-options";
import { FolderPage } from "@/app/_ui/files/views";
import { requireProject } from "../../../project";

export const metadata: Metadata = { title: "Ordner – Qatlas One" };

export default async function FolderInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; folderId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId, folderId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <FolderPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId, name: project.name }}
      folderId={folderId}
      query={toSearchParams(await searchParams)}
    />
  );
}
