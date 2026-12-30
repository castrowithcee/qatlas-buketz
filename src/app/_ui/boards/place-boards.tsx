import Link from "next/link";
import { notFound } from "next/navigation";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { Actor } from "@/lib/auth/actor";
import { placeTrashPath } from "@/lib/auth/routes";
import { listBoardTiles, type BoardPlace } from "@/lib/boards";
import { buttonClass } from "../button";
import { EmptyState } from "../empty-state";
import { pageCreation } from "../place-pages";
import { TemplateBoardButton } from "../templates/use-board";
import { BoardTiles } from "./board-tiles";
import { ImportNewBoard } from "./import-board";
import { NewBoardButton } from "./new-board";

type Where = { actor: Actor; workspaceId: string; place: BoardPlace };

/** The boards of a place and, for who may, the way to more. The page has checked the place. */
async function boardsOf({ actor, place }: Where) {
  const [boards, creation] = await Promise.all([
    listBoardTiles(actor, place, DEFAULT_TIME_ZONE),
    // A board is added by whoever may add a page.
    pageCreation(actor, place.kind, place.id),
  ]);
  if (!boards || !creation) notFound();
  return { boards, canEdit: creation.canCreate };
}

const EMPTY =
  "Zeichnet Abläufe, Pläne und Ideen gemeinsam auf einer freien Fläche.";

export async function PlaceBoards(where: Where) {
  const { workspaceId, place } = where;
  const { boards, canEdit } = await boardsOf(where);
  return (
    <section data-wide className="flex flex-col gap-2">
      <h2 className="sr-only">Boards</h2>
      {boards.length === 0 ? (
        <EmptyState
          title="Noch kein Board"
          action={
            canEdit && (
              <div className="flex flex-wrap items-start justify-center gap-2">
                <NewBoardButton
                  workspaceId={workspaceId}
                  place={place}
                  label="Erstes Board anlegen"
                />
                <TemplateBoardButton workspaceId={workspaceId} place={place} />
                <ImportNewBoard workspaceId={workspaceId} place={place} />
              </div>
            )
          }
        >
          {EMPTY}
        </EmptyState>
      ) : (
        <BoardTiles
          workspaceId={workspaceId}
          place={place}
          boards={boards}
          canEdit={canEdit}
        />
      )}
      {canEdit && (
        <div className="flex flex-wrap items-start gap-2">
          {boards.length > 0 && (
            <ImportNewBoard workspaceId={workspaceId} place={place} />
          )}
          <Link
            href={placeTrashPath(place.id)}
            className={`${buttonClass("quiet")} text-sm`}
          >
            Papierkorb
          </Link>
        </div>
      )}
    </section>
  );
}

/** The same as a section of an overview. */
export async function BoardsSection(where: Where) {
  const { workspaceId, place } = where;
  const { boards, canEdit } = await boardsOf(where);
  if (boards.length === 0 && !canEdit) return null;
  return (
    <section data-wide className="flex flex-col gap-1">
      <h2 className="text-sm font-[650]">Boards</h2>
      {boards.length > 0 && (
        <BoardTiles
          workspaceId={workspaceId}
          place={place}
          boards={boards}
          canEdit={canEdit}
        />
      )}
      {canEdit && (
        <div className="flex flex-wrap items-start gap-2">
          <TemplateBoardButton
            workspaceId={workspaceId}
            place={place}
            look="quiet"
          />
          <NewBoardButton
            workspaceId={workspaceId}
            place={place}
            look="quiet"
          />
          <ImportNewBoard workspaceId={workspaceId} place={place} />
        </div>
      )}
    </section>
  );
}
