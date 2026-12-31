import type { Metadata } from "next";
import { BoardPage } from "@/app/_ui/boards/board-page";
import { requireProject } from "../../project";

export const metadata: Metadata = { title: "Board – Qatlas One" };

export default async function BoardInProjectPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string; boardId: string }>;
}) {
  const { id, projectId, boardId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <BoardPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      boardId={boardId}
    />
  );
}
