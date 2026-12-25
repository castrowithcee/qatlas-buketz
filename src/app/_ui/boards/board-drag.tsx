"use client";

import type { ReactNode } from "react";
import { DragArea } from "../drag";
import { embedDropped } from "../embed/embed";
import { describeEmbed } from "../embed/words";

/** Of an entry that shows a board: it is picked up anywhere, and a click on it stays a click. */
export const draggableBoard = (id: string) => ({
  "data-drag-item": id,
  "data-drag-card": "",
});

/** Around a list of boards, which are dragged from there to a page. */
export function BoardDragArea({ children }: { children: ReactNode }) {
  return (
    <DragArea
      label={describeEmbed}
      onDrop={(drop) => {
        void embedDropped(drop, { kind: "board", id: drop.item });
      }}
      className="min-w-0"
    >
      {children}
    </DragArea>
  );
}
