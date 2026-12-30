import Link from "next/link";
import { notFound } from "next/navigation";
import { DEFAULT_TIME_ZONE } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/values";
import type { Actor } from "@/lib/auth/actor";
import { placeBoardsPath } from "@/lib/auth/routes";
import { listAllBoardTiles } from "@/lib/boards";
import { listFilePlaces } from "@/lib/files";
import { AppPage } from "../../app-page";
import { buttonClass } from "../../button";
import { EmptyState } from "../../empty-state";
import { PlaceFilter } from "../../files/place-filter";
import { AreaBoardTiles } from "../board-tiles";
import {
  BOARDS_PER_PART,
  boardsQuery,
  MAX_PARTS,
  readBoards,
  shownAs,
} from "./address";
import { BoardTable, type ListedBoard } from "./board-table";
import { SortMenu, ViewSwitch } from "./controls";
import { LiveBoards } from "./live-boards";
import { TemplateBoardButton } from "../../templates/use-board";
import { NewAreaBoard } from "./new-board";

/** The boards of all places of a workspace. */
export async function BoardsArea({
  actor,
  workspaceId,
  query,
}: {
  actor: Actor;
  workspaceId: string;
  query: URLSearchParams;
}) {
  const places = (await listFilePlaces(actor, workspaceId)).flatMap(
    ({ kind, ...place }) => (kind === "base" ? [] : [{ kind, ...place }]),
  );
  const read = readBoards(query);
  const address = {
    ...read,
    placeIds: read.placeIds.filter((id) => places.some((p) => p.id === id)),
  };
  const { view, sort, placeIds, parts, start } = address;
  const found = await listAllBoardTiles(
    actor,
    workspaceId,
    {
      placeIds: placeIds.length > 0 ? placeIds : null,
      sort,
      limit: parts * BOARDS_PER_PART,
      offset: start,
    },
    DEFAULT_TIME_ZONE,
  );
  if (!found) notFound();

  const open = places
    .filter(({ isOpen }) => isOpen)
    .map(({ id, kind, name }) => ({ id, kind, name }));
  const boards: ListedBoard[] = found.items.flatMap((board) => {
    const place = places.find(({ id }) => id === board.placeId);
    if (!place) return [];
    const { id, kind, name, isOpen } = place;
    return [{ ...board, place: { id, kind, name }, canEdit: isOpen }];
  });
  const path = placeBoardsPath(workspaceId, null);
  const hasAny = found.placeIds.length > 0;
  const to = (change: Partial<typeof address>) =>
    path + boardsQuery({ ...address, ...change });

  return (
    <LiveBoards accountId={actor.accountId} workspaceId={workspaceId}>
      <AppPage
        title="Boards"
        action={
          hasAny &&
          open.length > 0 && (
            <div className="flex items-start gap-2">
              <TemplateBoardButton
                workspaceId={workspaceId}
                places={open}
                compact
              />
              <NewAreaBoard workspaceId={workspaceId} places={open} compact />
            </div>
          )
        }
      >
        <section data-wide className="flex min-w-0 flex-col gap-3">
          <h2 className="sr-only">Alle Boards</h2>
          {!hasAny ? (
            <EmptyState
              title="Noch kein Board"
              action={
                open.length > 0 && (
                  <div className="flex flex-wrap items-start justify-center gap-2">
                    <NewAreaBoard
                      workspaceId={workspaceId}
                      places={open}
                      label="Erstes Board anlegen"
                    />
                    <TemplateBoardButton
                      workspaceId={workspaceId}
                      places={open}
                    />
                  </div>
                )
              }
            >
              Zeichnet Abläufe, Pläne und Ideen gemeinsam auf einer freien
              Fläche.
            </EmptyState>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <ViewSwitch workspaceId={workspaceId} address={address} />
                <div className="ml-auto flex items-center gap-1.5">
                  <SortMenu workspaceId={workspaceId} address={address} />
                  <PlaceFilter
                    path={path}
                    keep={shownAs(address)}
                    places={places.filter(
                      ({ id }) =>
                        found.placeIds.includes(id) || placeIds.includes(id),
                    )}
                    chosen={placeIds}
                  />
                </div>
              </div>
              {start > 0 && (
                <Link
                  href={to({ parts: 1, start: 0 })}
                  className={`${buttonClass()} self-start`}
                >
                  Zum Anfang der Liste
                </Link>
              )}
              {boards.length === 0 ? (
                <p className="text-muted flex flex-wrap items-center gap-x-2 text-sm">
                  {start > 0
                    ? "Ab hier gibt es nichts mehr."
                    : "An den gewählten Orten liegt kein Board."}
                  {start === 0 && (
                    <Link
                      href={to({ placeIds: [], parts: 1 })}
                      className="min-h-target inline-flex items-center underline"
                    >
                      Filter entfernen
                    </Link>
                  )}
                </p>
              ) : view === "table" ? (
                <BoardTable workspaceId={workspaceId} boards={boards} />
              ) : (
                <AreaBoardTiles workspaceId={workspaceId} boards={boards} />
              )}
              {found.more && (
                <Link
                  href={
                    parts < MAX_PARTS
                      ? to({ parts: parts + 1 })
                      : to({ parts: 1, start: start + parts * BOARDS_PER_PART })
                  }
                  // More of the same list is no step to go back to.
                  replace={parts < MAX_PARTS}
                  scroll={parts >= MAX_PARTS}
                  className={`${buttonClass()} self-start`}
                >
                  {parts < MAX_PARTS
                    ? "Weitere laden"
                    : "Nächste Boards zeigen"}
                </Link>
              )}
            </>
          )}
        </section>
      </AppPage>
    </LiveBoards>
  );
}
