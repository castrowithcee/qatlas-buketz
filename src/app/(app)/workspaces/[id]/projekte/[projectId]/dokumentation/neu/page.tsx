import type { Metadata } from "next";
import { NewPlacePage } from "@/app/_ui/place-pages";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Neue Seite – Buketz" };

export default async function NewPageInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string }>;
  searchParams: Promise<{ unter?: string | string[] }>;
}) {
  const { id, projectId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <NewPlacePage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: project.id, name: project.name }}
      parentId={(await searchParams).unter}
    />
  );
}
