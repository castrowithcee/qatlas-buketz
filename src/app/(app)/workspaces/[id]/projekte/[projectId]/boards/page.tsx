import type { Metadata } from "next";
import { PlaceBoards } from "@/app/_ui/boards/place-boards";
import { requireProject } from "../project";

export const metadata: Metadata = { title: "Boards – Qatlas One" };

export default async function BoardsInProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <PlaceBoards
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
    />
  );
}
