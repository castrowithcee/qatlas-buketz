import type { Metadata } from "next";
import { BoardHistory } from "@/app/_ui/boards/board-history";
import type { Query } from "@/app/_ui/history/items";
import { requirePersonal } from "../../../personal";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BoardHistoryInPersonalAreaPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; personalId: string; boardId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, personalId, boardId } = await params;
  const { actor } = await requirePersonal(id, personalId);
  return (
    <BoardHistory
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId }}
      boardId={boardId}
      query={await searchParams}
    />
  );
}
