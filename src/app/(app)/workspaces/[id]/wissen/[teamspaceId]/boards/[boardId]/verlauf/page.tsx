import type { Metadata } from "next";
import { BoardHistory } from "@/app/_ui/boards/board-history";
import type { Query } from "@/app/_ui/history/items";
import { requireTeamspace } from "../../../teamspace";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BoardHistoryInTeamspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; teamspaceId: string; boardId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, teamspaceId, boardId } = await params;
  const { actor } = await requireTeamspace(id, teamspaceId);
  return (
    <BoardHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "teamspace", id: teamspaceId }}
      boardId={boardId}
      query={await searchParams}
    />
  );
}
