import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LiveBoards } from "@/app/_ui/boards/area/live-boards";
import { BoardPage } from "@/app/_ui/boards/board-page";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../../own-workspaces";

export const metadata: Metadata = { title: "Board – Qatlas One" };

export default async function BoardInWorkspacePage({
  params,
}: {
  params: Promise<{ id: string; boardId: string }>;
}) {
  const { id, boardId } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  return (
    <LiveBoards accountId={actor.accountId} workspaceId={id}>
      {/* No head of a place stands above the board here. */}
      <main className="flex w-full min-w-0 flex-col [--place-head:0px]">
        <BoardPage
          actor={actor}
          workspaceId={id}
          place={null}
          boardId={boardId}
        />
      </main>
    </LiveBoards>
  );
}
