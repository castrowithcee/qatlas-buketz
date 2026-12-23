import type { Metadata } from "next";
import { PlacePageVersion } from "@/app/_ui/page-versions";
import { requireProject } from "../../../../project";

export const metadata: Metadata = { title: "Version – Buketz" };

export default async function PageVersionInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{
    id: string;
    projectId: string;
    pageId: string;
    number: string;
  }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, projectId, pageId, number } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlacePageVersion
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: project.id, name: project.name }}
      pageId={pageId}
      number={number}
      query={await searchParams}
    />
  );
}
