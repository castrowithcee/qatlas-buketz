import type { Metadata } from "next";
import { BoardHistory } from "@/app/_ui/boards/board-history";
import type { Query } from "@/app/_ui/history/items";
import { requireProject } from "../../../project";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BoardHistoryInProjectPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; projectId: string; boardId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, projectId, boardId } = await params;
  const { actor } = await requireProject(id, projectId);
  return (
    <BoardHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "project", id: projectId }}
      boardId={boardId}
      query={await searchParams}
    />
  );
}
