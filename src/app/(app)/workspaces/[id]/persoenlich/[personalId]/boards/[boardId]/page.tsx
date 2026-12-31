import type { Metadata } from "next";
import { BoardPage } from "@/app/_ui/boards/board-page";
import { requirePersonal } from "../../personal";

export const metadata: Metadata = { title: "Board – Qatlas One" };

export default async function BoardInPersonalPage({
  params,
}: {
  params: Promise<{ id: string; personalId: string; boardId: string }>;
}) {
  const { id, personalId, boardId } = await params;
  const { actor } = await requirePersonal(id, personalId);
  return (
    <BoardPage
      actor={actor}
      workspaceId={id}
      place={{ kind: "personal", id: personalId }}
      boardId={boardId}
    />
  );
}
