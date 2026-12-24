import { notFound, redirect } from "next/navigation";
import { deletionTimes } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/papierkorb/trash-data";
import type { Actor } from "@/lib/auth/actor";
import { boardPath } from "@/lib/auth/routes";
import { getBoard, getTrashedBoard, type BoardPlace } from "@/lib/boards";
import { maxFileBytes } from "@/lib/files/upload";
import { readSymbolsOf } from "@/lib/symbols";
import { pageCreation } from "../place-pages";
import { BoardView } from "./board-view";
import { DeletedBoard } from "./deleted-board";

/** The page of a board. The calling page has checked the place and its workspace. */
export async function BoardPage({
  actor,
  workspaceId,
  place,
  boardId,
}: {
  actor: Actor;
  workspaceId: string;
  place: BoardPlace;
  boardId: string;
}) {
  const [board, creation] = await Promise.all([
    getBoard(actor, boardId, [
      "id",
      "name",
      "version",
      "background",
      "gridSize",
      "gridEnabled",
      "projectId",
      "teamspaceId",
      "personalId",
    ]),
    pageCreation(actor, place.kind, place.id),
  ]);
  if (!creation) notFound();
  if (!board) {
    const trashed = await getTrashedBoard(actor, place, boardId);
    if (!trashed) notFound();
    const { id, name, version, deletedBy } = trashed;
    return (
      <section className="flex flex-col gap-3">
        <h1 className="font-[650] wrap-anywhere">{name}</h1>
        <DeletedBoard
          key={id}
          placeId={place.id}
          board={{ id, version, deletedBy, ...deletionTimes(trashed) }}
        />
      </section>
    );
  }
  const lies: BoardPlace = board.projectId
    ? { kind: "project", id: board.projectId }
    : board.teamspaceId
      ? { kind: "teamspace", id: board.teamspaceId }
      : { kind: "personal", id: board.personalId! };
  if (lies.id !== place.id.toLowerCase()) {
    redirect(boardPath(workspaceId, lies, board.id!));
  }
  const symbolOf = await readSymbolsOf(actor, [board.id!]);
  return (
    <BoardView
      key={board.id}
      accountId={actor.accountId}
      workspaceId={workspaceId}
      place={{ kind: place.kind, id: lies.id }}
      board={{
        id: board.id!,
        name: board.name!,
        version: board.version!,
        symbol: symbolOf(board.id!),
        look: {
          background: board.background!,
          gridSize: board.gridSize!,
          gridEnabled: board.gridEnabled!,
        },
      }}
      canEdit={creation.canCreate}
      maxFileBytes={maxFileBytes()}
    />
  );
}
