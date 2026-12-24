"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { boardPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import { createBoardAction } from "../board-actions";
import { Button } from "../button";
import { Notice } from "../form";
import { rememberOpened } from "../history/history-link";

/** Boards made here that have not been shown yet: their name can be changed right away. */
export const unnamedBoards = new Set<string>();

/** Creates a board in a place and opens it. */
export function useNewBoard(workspaceId: string, place: BoardPlace) {
  const router = useRouter();
  const busy = useRef(false);
  const [error, setError] = useState<string>();
  async function create() {
    if (busy.current) return;
    busy.current = true;
    setError(undefined);
    const answer = await createBoardAction({
      kind: place.kind,
      id: place.id,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") {
      busy.current = false;
      return setError(answer.message);
    }
    unnamedBoards.add(answer.id);
    const href = boardPath(workspaceId, place, answer.id);
    rememberOpened(href);
    router.push(href);
    busy.current = false;
  }
  return { create, error };
}

export function NewBoardButton({
  workspaceId,
  place,
  label = "Board",
  look = "primary",
  compact,
}: {
  workspaceId: string;
  place: BoardPlace;
  label?: string;
  look?: "primary" | "quiet";
  /** A phone shows the sign alone. */
  compact?: boolean;
}) {
  const { create, error } = useNewBoard(workspaceId, place);
  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        look={look}
        icon="plus"
        compact={compact}
        label={compact ? "Board anlegen" : undefined}
        onClick={() => void create()}
      >
        {label}
      </Button>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
  );
}
