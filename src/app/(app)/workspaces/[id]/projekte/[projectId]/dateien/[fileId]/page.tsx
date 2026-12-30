import type { Metadata } from "next";
import { FilePage } from "@/app/_ui/files/file-page";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Datei – Qatlas One" };

export default async function FileInProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; fileId: string }>;
}) {
  const { id, projectId, fileId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <FilePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId, name: project.name }}
      fileId={fileId}
    />
  );
}
