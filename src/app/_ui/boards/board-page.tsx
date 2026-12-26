import { notFound, redirect } from "next/navigation";
import { deletionTimes } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/einstellungen/papierkorb/trash-data";
import type { Actor } from "@/lib/auth/actor";
import { boardPath } from "@/lib/auth/routes";
import {
  findTrashedBoard,
  getBoard,
  getTrashedBoard,
  type BoardPlace,
} from "@/lib/boards";
import { listFilePlaces } from "@/lib/files";
import { maxFileBytes } from "@/lib/files/upload";
import { hasPlacePermission } from "@/lib/permissions";
import { listGuestLinks } from "@/lib/shares";
import { readSymbolsOf } from "@/lib/symbols";
import { pageCreation } from "../place-pages";
import { BoardView } from "./board-view";
import { DeletedBoard } from "./deleted-board";

/**
 * The page of a board. With a place the calling page has checked it and its workspace; without one
 * it is opened among the boards of the workspace.
 */
export async function BoardPage({
  actor,
  workspaceId,
  place,
  boardId,
}: {
  actor: Actor;
  workspaceId: string;
  place: BoardPlace | null;
  boardId: string;
}) {
  const [board, ofPlace] = await Promise.all([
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
    place && pageCreation(actor, place.kind, place.id),
  ]);
  if (place && !ofPlace) notFound();
  if (!board) {
    const trashed = place
      ? await getTrashedBoard(actor, place, boardId).then(
          (found) => found && { ...found, placeId: place.id },
        )
      : await findTrashedBoard(actor, workspaceId, boardId);
    if (!trashed) notFound();
    const { id, name, version, deletedBy, placeId } = trashed;
    return (
      <section className="flex flex-col gap-3">
        <h1 className="font-[650] wrap-anywhere">{name}</h1>
        <DeletedBoard
          key={id}
          placeId={placeId}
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
  if (place && lies.id !== place.id.toLowerCase()) {
    redirect(boardPath(workspaceId, lies, board.id!));
  }
  // The address of the workspace must not show a board of another one.
  if (
    !place &&
    !(await listFilePlaces(actor, workspaceId)).some(({ id }) => id === lies.id)
  ) {
    notFound();
  }
  const creation =
    ofPlace ?? (await pageCreation(actor, lies.kind, lies.id)) ?? notFound();
  const [hasHistory, symbolOf, guests] = await Promise.all([
    hasPlacePermission(lies.kind, actor, lies.id, "project.history"),
    readSymbolsOf(actor, [board.id!]),
    creation.canShare ? listGuestLinks(actor, board.id!) : null,
  ]);
  const open =
    guests?.status === "ok" && !guests.refused
      ? guests.links.filter(({ isExpired }) => !isExpired)
      : [];
  return (
    <BoardView
      key={board.id}
      accountId={actor.accountId}
      workspaceId={workspaceId}
      place={lies}
      inArea={!place}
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
      canShare={creation.canShare}
      guestLinks={open.length}
      maxFileBytes={maxFileBytes()}
      hasHistory={hasHistory}
    />
  );
}
