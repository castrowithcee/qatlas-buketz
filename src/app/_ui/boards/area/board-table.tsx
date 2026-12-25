"use client";

import { useState } from "react";
import { boardPath } from "@/lib/auth/routes";
import type { BoardPlace, PlacedBoardTile } from "@/lib/boards";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import { Actor } from "../../actor";
import { renameBoardAction } from "../../board-actions";
import { DataTable } from "../../data-table";
import { rememberOpened } from "../../history/history-link";
import { lastChangeDay } from "../../last-change";
import { placeLabel } from "../../place-names";
import { Rename } from "../../rename";
import { Named, Sign } from "../../symbol";
import { SaidLine, type Said } from "../../watch";
import { BoardDragArea, draggableBoard } from "../board-drag";
import { BoardMenu } from "../board-menu";

/** Where a board can lie, so never a base. */
export type NamedPlace = BoardPlace & { name: string };

/** A board with the place it lies in. */
export type ListedBoard = PlacedBoardTile & {
  place: NamedPlace;
  canEdit: boolean;
};

const placeName = ({ place }: ListedBoard) =>
  placeLabel(place.kind, place.name);

export function BoardTable({
  workspaceId,
  boards,
}: {
  workspaceId: string;
  boards: ListedBoard[];
}) {
  const [renaming, setRenaming] = useState<string>();
  const [said, setSaid] = useState<Said>();
  const hrefOf = ({ id }: ListedBoard) => boardPath(workspaceId, null, id);
  return (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {said && <SaidLine {...said} />}
      <BoardDragArea workspaceId={workspaceId}>
        <DataTable
          label="Boards"
          rows={boards}
          rowData={({ id }) => draggableBoard(id)}
          name={({ name }) => name}
          href={hrefOf}
          icon={({ id, symbol }) => (
            <Sign kind="board" id={id} symbol={symbol} />
          )}
          renderName={(board, usual) =>
            renaming === board.id ? (
              <Rename
                name={board.name}
                maxLength={BOARD_NAME_MAX_LENGTH}
                save={async (next) => {
                  const answer = await renameBoardAction(
                    board.id,
                    board.version,
                    next,
                  );
                  if (answer.status === "refused") return answer.message;
                }}
                onClose={() => setRenaming(undefined)}
              />
            ) : (
              // So that the way back of the board leads to this list as it is.
              <span
                className="contents"
                onClickCapture={() => rememberOpened(hrefOf(board))}
              >
                {usual}
              </span>
            )
          }
          subline={(board) =>
            `${placeName(board)}, ${lastChangeDay(board.lastChange)}`
          }
          columns={[
            {
              key: "place",
              title: "Ort",
              render: (board) => (
                <Named
                  kind={board.place.kind}
                  id={board.place.id}
                  name={placeName(board)}
                />
              ),
            },
            {
              key: "by",
              title: "Von",
              render: ({ lastChange: { by } }) => by && <Actor actor={by} />,
            },
            {
              key: "on",
              title: "Zuletzt bearbeitet",
              render: ({ lastChange }) => (
                <span className="whitespace-nowrap tabular-nums">
                  {lastChangeDay(lastChange)}
                </span>
              ),
            },
          ]}
          menu={(board) => (
            <span data-drag-menu className="contents">
              <BoardMenu
                workspaceId={workspaceId}
                place={{ kind: board.place.kind, id: board.place.id }}
                board={board}
                canEdit={board.canEdit}
                canShare={board.canShare}
                inArea
                hasHistory={board.lastChange.at !== null}
                onRename={() => setRenaming(board.id)}
                tell={(tone, text) => setSaid({ tone, text })}
              />
            </span>
          )}
        />
      </BoardDragArea>
    </div>
  );
}
