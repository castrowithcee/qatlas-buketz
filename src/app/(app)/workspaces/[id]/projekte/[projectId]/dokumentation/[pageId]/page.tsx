import type { Metadata } from "next";
import { PlacePage } from "@/app/_ui/place-pages";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Seite – Qatlas One" };

export default async function PageInProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; pageId: string }>;
}) {
  const { id, projectId, pageId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlacePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: project.id, name: project.name }}
      pageId={pageId}
    />
  );
}
