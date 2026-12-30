import type { Metadata } from "next";
import { BoardPage } from "@/app/_ui/boards/board-page";
import { requireTeamspace } from "../../teamspace";

export const metadata: Metadata = { title: "Board – Qatlas One" };

export default async function BoardInTeamspacePage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string; boardId: string }>;
}) {
  const { id, teamspaceId, boardId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <BoardPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
      boardId={boardId}
    />
  );
}
