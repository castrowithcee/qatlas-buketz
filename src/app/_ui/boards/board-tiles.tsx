"use client";

import Link from "next/link";
import { useState } from "react";
import { API_V1_PREFIX, boardPath } from "@/lib/auth/routes";
import type { BoardPlace, BoardTile as Tile } from "@/lib/boards";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import { renameBoardAction } from "../board-actions";
import { rememberOpened } from "../history/history-link";
import { ShortLastChange } from "../last-change";
import { Rename } from "../rename";
import { placeLabel } from "../place-names";
import { Named, Sign } from "../symbol";
import { SaidLine, type Said } from "../watch";
import type { ListedBoard } from "./area/board-table";
import { BoardDragArea, draggableBoard } from "./board-drag";
import { BoardMenu } from "./board-menu";

// Shown in lists of boards. Nothing of the drawing surface or of its shared document belongs here.

/** The grid around tiles. */
export const BOARD_GRID =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-3.5";

/** One board with its picture. The whole tile leads to it. */
export function BoardTile({
  workspaceId,
  place,
  board,
  canEdit,
  placeName,
  inArea = false,
}: {
  workspaceId: string;
  place: BoardPlace;
  board: Tile;
  canEdit: boolean;
  /** Named where boards of several places stand together. */
  placeName?: string;
  /** Opens below the boards of the workspace instead of those of its place. */
  inArea?: boolean;
}) {
  const [renaming, setRenaming] = useState(false);
  const [said, setSaid] = useState<Said>();
  const { id, name, version, revision, symbol, lastChange, seesHistory } =
    board;
  const href = boardPath(workspaceId, inArea ? null : place, id);
  return (
    <li
      {...draggableBoard(id)}
      className="border-line hover:border-control rounded-content relative flex min-w-0 flex-col overflow-hidden border"
    >
      {/* The address changes with the board, so that no old picture stays. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`${API_V1_PREFIX}boards/${id}/svg?v=${revision}-${version}`}
        alt=""
        loading="lazy"
        decoding="async"
        draggable={false}
        className="board-picture h-[140px] w-full object-contain p-2 md:h-[150px]"
      />
      <div className="border-line flex min-w-0 items-start gap-1 border-t py-2.5 pr-2 pl-3.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="flex min-w-0 items-center gap-[7px] text-sm font-semibold">
            <Sign kind="board" id={id} symbol={symbol} />
            {renaming ? (
              <span className="relative min-w-0 flex-1">
                <Rename
                  name={name}
                  maxLength={BOARD_NAME_MAX_LENGTH}
                  save={async (next) => {
                    const answer = await renameBoardAction(id, version, next);
                    if (answer.status === "refused") return answer.message;
                  }}
                  onClose={() => setRenaming(false)}
                />
              </span>
            ) : (
              <Link
                href={href}
                // Not before it is opened: the page of a board brings much with it.
                prefetch={false}
                onClick={() => rememberOpened(href)}
                className="flex min-w-0 items-center wrap-anywhere after:absolute after:inset-0"
              >
                {name}
              </Link>
            )}
          </h3>
          {placeName !== undefined && (
            <p className="text-muted text-xs">
              <Named
                kind={place.kind}
                id={place.id}
                name={placeLabel(place.kind, placeName)}
              />
            </p>
          )}
          <p className="text-muted text-xs">
            <ShortLastChange {...lastChange} />
          </p>
          {said && <SaidLine {...said} />}
        </div>
        {/* Above the link, which covers the tile. */}
        <span data-drag-menu className="relative flex shrink-0">
          <BoardMenu
            workspaceId={workspaceId}
            place={place}
            board={board}
            canEdit={canEdit}
            canShare={board.canShare}
            inArea={inArea}
            // The time is only there for who may see the history.
            hasHistory={seesHistory}
            onRename={() => setRenaming(true)}
            tell={(tone, text) => setSaid({ tone, text })}
          />
        </span>
      </div>
    </li>
  );
}

export function BoardTiles({
  boards,
  ...where
}: Omit<Parameters<typeof BoardTile>[0], "board"> & { boards: Tile[] }) {
  return (
    <BoardDragArea workspaceId={where.workspaceId}>
      <ul aria-label="Boards" className={BOARD_GRID}>
        {boards.map((board) => (
          <BoardTile key={board.id} {...where} board={board} />
        ))}
      </ul>
    </BoardDragArea>
  );
}

/** Tiles of boards from several places, which open among those of the workspace. */
export function AreaBoardTiles({
  workspaceId,
  boards,
}: {
  workspaceId: string;
  boards: ListedBoard[];
}) {
  return (
    <BoardDragArea workspaceId={workspaceId}>
      <ul aria-label="Boards" className={BOARD_GRID}>
        {boards.map((board) => (
          <BoardTile
            key={board.id}
            workspaceId={workspaceId}
            place={{ kind: board.place.kind, id: board.place.id }}
            placeName={board.place.name}
            board={board}
            canEdit={board.canEdit}
            inArea
          />
        ))}
      </ul>
    </BoardDragArea>
  );
}
