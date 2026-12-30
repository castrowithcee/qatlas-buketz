import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LiveBoards } from "@/app/_ui/boards/area/live-boards";
import { BoardHistory } from "@/app/_ui/boards/board-history";
import type { Query } from "@/app/_ui/history/items";
import { requireSession } from "@/lib/auth/page";
import { currentActor } from "../../../../../own-workspaces";

export const metadata: Metadata = { title: "Verlauf – Qatlas One" };

export default async function BoardHistoryInWorkspacePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; boardId: string }>;
  searchParams: Promise<Query>;
}) {
  const { id, boardId } = await params;
  await requireSession();
  const actor = await currentActor();
  if (!actor) notFound();
  return (
    <LiveBoards accountId={actor.accountId} workspaceId={id}>
      <main className="flex w-full min-w-0 flex-col">
        <BoardHistory
          actor={actor}
          workspaceId={id}
          place={null}
          boardId={boardId}
          query={await searchParams}
        />
      </main>
    </LiveBoards>
  );
}
