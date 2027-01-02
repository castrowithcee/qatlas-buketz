"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath, historyPath, placeBoardsPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import type { BoardLook } from "@/lib/boards/format/look";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import type { PageSymbol } from "@/lib/symbols/rules";
import { BoardCanvas } from "../board/board-canvas";
import { useBoard } from "../board/use-board";
import { renameBoardAction, setBoardLookAction } from "../board-actions";
import { Button } from "../button";
import { People } from "../editor/people";
import { HistoryBack, HistoryLink } from "../history/history-link";
import { Icon } from "../icons";
import { Rename } from "../rename";
import { SaveMark } from "../save-state";
import { SymbolButton } from "../symbol-button";
import { SaidLine, type Said } from "../watch";
import { BoardMenu } from "./board-menu";
import { GuestLinksMark, GuestLinksSheet } from "./guest-links-sheet";
import { unnamedBoards } from "./new-board";

// The phone gives the surface all between the head of the place and its bar of areas.
const INLINE =
  "h-[calc(100dvh-var(--place-head,7.5rem)-var(--phone-bar,3.5rem)-1px-env(safe-area-inset-top)-env(safe-area-inset-bottom))] min-h-80 md:h-[calc(100dvh-var(--top-bar)-0.5rem-2px-var(--place-head,7.5rem))]";
const FULL =
  "bg-bg fixed inset-0 z-20 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]";

/** The open board with its head. Only this brings the drawing surface and its shared document. */
export function BoardView({
  accountId,
  workspaceId,
  place,
  board,
  canEdit,
  canShare,
  guestLinks,
  maxFileBytes,
  inArea = false,
  hasHistory,
}: {
  accountId: string;
  workspaceId: string;
  place: BoardPlace;
  board: {
    id: string;
    name: string;
    version: number;
    symbol: PageSymbol | null;
    look: BoardLook;
  };
  /** Whether the account may edit in the place, which is not archived. */
  canEdit: boolean;
  /** Whether the account manages the place. */
  canShare: boolean;
  /** Those that let guests in now, 0 for whoever does not manage the place. */
  guestLinks: number;
  maxFileBytes: number;
  /** Opened among the boards of the workspace, which the way back leads to. */
  inArea?: boolean;
  /** Whether the account may see the history of the place. */
  hasHistory: boolean;
}) {
  const { id, name, version, symbol, look } = board;
  const open = useBoard({ accountId, boardId: id, placeId: place.id });
  const [renaming, setRenaming] = useState(
    () => canEdit && unnamedBoards.has(id),
  );
  useEffect(() => void unnamedBoards.delete(id), [id]);
  const [isFull, setFull] = useState(false);
  const leaveFull = useCallback(() => setFull(false), []);
  const [sharing, setSharing] = useState(false);
  const [said, setSaid] = useState<Said>();
  const storeLook = useCallback(
    (change: Partial<BoardLook>) => {
      void setBoardLookAction(id, change)
        .catch(() => ({ status: "refused", message: NO_ANSWER }) as const)
        .then((answer) => {
          if (answer.status === "refused") {
            setSaid({ tone: "error", text: answer.message });
          }
        });
    },
    [id],
  );
  const list = placeBoardsPath(workspaceId, inArea ? null : place);
  // Both have to allow it: the page knows of the place, the open board of what holds by now.
  const target =
    canEdit && open.canEdit
      ? { kind: place.kind, id: place.id, maxFileBytes }
      : null;

  return (
    <div
      data-flush
      data-wide
      data-board-full={isFull || undefined}
      className={`flex min-w-0 flex-col ${isFull ? FULL : INLINE}`}
    >
      <header className="border-rule @container flex min-h-12 shrink-0 flex-wrap items-center gap-x-1.5 border-b px-1 py-1 md:px-4">
        <HistoryBack
          href={list}
          label="Zurück zu Boards"
          className="text-muted rounded-control flex size-[44px] shrink-0 items-center justify-center md:hidden"
        >
          <Icon name="back" className="size-5" />
        </HistoryBack>
        <p className="text-muted flex shrink-0 items-center gap-1.5 text-sm max-md:hidden">
          <Link
            href={list}
            prefetch={false}
            className="hover:text-fg min-h-target inline-flex items-center"
          >
            Boards
          </Link>
          <span aria-hidden="true">/</span>
        </p>
        <SymbolButton
          kind="board"
          id={id}
          name={name}
          symbol={symbol}
          placeId={place.id}
          canChange={canEdit}
        />
        {renaming ? (
          <span className="max-w-80 min-w-32 flex-1">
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
          <h1 className="line-clamp-2 min-w-16 font-[650] wrap-anywhere">
            {name}
          </h1>
        )}
        {guestLinks > 0 && (
          <GuestLinksMark count={guestLinks} onOpen={() => setSharing(true)} />
        )}
        <BoardMenu
          workspaceId={workspaceId}
          place={place}
          board={board}
          canEdit={canEdit}
          canShare={canShare}
          isOpen
          inArea={inArea}
          hasHistory={hasHistory}
          onRename={() => setRenaming(true)}
          tell={(tone, text) => setSaid({ tone, text })}
        />
        <div className="ml-auto flex min-w-0 items-center gap-2 pl-1">
          <SaveMark
            state={open.document ? open.save : undefined}
            isOffline={open.isOffline}
            compact
          />
          {open.presence && (
            <People presence={open.presence} label="Auch auf diesem Board" />
          )}
          {canShare && (
            // A phone has it in the menu, where the head has no room.
            <Button
              look="quiet"
              icon="share"
              className="max-md:hidden"
              aria-haspopup="dialog"
              onClick={() => setSharing(true)}
            >
              Teilen
            </Button>
          )}
          {hasHistory && (
            <HistoryLink
              href={historyPath(
                boardPath(workspaceId, inArea ? null : place, id),
              )}
            />
          )}
          <Button
            look="quiet"
            compact
            icon={isFull ? "minimize" : "maximize"}
            aria-label={isFull ? "Vollbild beenden" : "Vollbild"}
            data-tip={isFull ? "Vollbild beenden" : "Vollbild"}
            onClick={() => setFull(!isFull)}
          >
            {isFull ? "Vollbild beenden" : "Vollbild"}
          </Button>
        </div>
        {said && (
          <div className="basis-full px-2 wrap-anywhere">
            <SaidLine {...said} />
          </div>
        )}
      </header>
      {sharing && (
        <GuestLinksSheet
          board={board}
          isReadOnly={!canEdit}
          onClose={() => setSharing(false)}
        />
      )}
      <div className="min-h-0 flex-1">
        <BoardCanvas
          key={id}
          board={open}
          name={name}
          look={look}
          target={target}
          onLook={storeLook}
          autoFocus={!renaming}
          onEscape={isFull ? leaveFull : undefined}
        />
      </div>
    </div>
  );
}
