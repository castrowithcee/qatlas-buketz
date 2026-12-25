"use client";

import type { ReactNode } from "react";
import { DragArea } from "../drag";
import { describeEmbed, embedDropped } from "../embed/embed";

/** Of an entry that shows a board: it is picked up anywhere, and a click on it stays a click. */
export const draggableBoard = (id: string) => ({
  "data-drag-item": id,
  "data-drag-card": "",
});

/** Around a list of boards, which are dragged from there to a page. */
export function BoardDragArea({
  workspaceId,
  children,
}: {
  workspaceId: string;
  children: ReactNode;
}) {
  const board = (id: string) => ({ kind: "board" as const, id, workspaceId });
  return (
    <DragArea
      label={(drop, point) => describeEmbed(drop, board(drop.item), point)}
      onDrop={(drop) => {
        void embedDropped(drop, board(drop.item));
      }}
      className="min-w-0"
    >
      {children}
    </DragArea>
  );
}
