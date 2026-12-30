import type { Metadata } from "next";
import type { Query } from "@/app/_ui/history/items";
import { PlacePageHistory } from "@/app/_ui/page-history";
import { requireProject } from "../../../project";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function PageHistoryInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; pageId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, projectId, pageId } = await params;
  const { actor, project } = await requireProject(id, projectId);
  return (
    <PlacePageHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: project.id }}
      pageId={pageId}
      query={await searchParams}
    />
  );
}
