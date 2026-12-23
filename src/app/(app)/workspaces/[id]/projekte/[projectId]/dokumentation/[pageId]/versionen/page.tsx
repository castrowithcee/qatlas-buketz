import type { Metadata } from "next";
import { PlacePageVersions } from "@/app/_ui/page-versions";
import { requireProject } from "../../../project";

export const metadata: Metadata = { title: "Versionen – Buketz" };

export default async function PageVersionsInProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; pageId: string }>;
}) {
  const { id, projectId, pageId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlacePageVersions
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: project.id, name: project.name }}
      pageId={pageId}
    />
  );
}
