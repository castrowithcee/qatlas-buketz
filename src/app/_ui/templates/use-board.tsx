"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { boardPath } from "@/lib/auth/routes";
import type { BoardPlace } from "@/lib/boards";
import { unnamedBoards } from "../boards/new-board";
import { Button } from "../button";
import { NO_ANSWER } from "../button-run";
import { rememberOpened } from "../history/history-link";
import { useOwnPlaces } from "../own-places";
import { createFromTemplateAction } from "./actions";
import { TemplatePicker } from "./picker";

/** The button "Vorlage" beside the one that creates an empty board. Nothing for a guest. */
export function TemplateBoardButton({
  workspaceId,
  compact,
  look = "secondary",
  ...where
}: {
  workspaceId: string;
  /** A phone shows the sign alone. */
  compact?: boolean;
  look?: "secondary" | "quiet";
} & (
  | { place: BoardPlace }
  /** Chosen in the window; the board opens among those of the workspace. */
  | { places: (BoardPlace & { name: string })[] }
)) {
  const router = useRouter();
  const [isOpen, setOpen] = useState(false);
  if (!useOwnPlaces().templates.has(workspaceId)) return null;

  async function use(templateId: string, placeId: string) {
    const place =
      "place" in where
        ? where.place
        : where.places.find(({ id }) => id === placeId)!;
    const answer = await createFromTemplateAction(templateId, {
      place: { kind: place.kind, id: place.id },
      parentId: null,
    }).catch(() => ({ status: "refused" as const, message: NO_ANSWER }));
    if (answer.status === "refused") return answer.message;
    unnamedBoards.add(answer.id);
    const href = boardPath(
      workspaceId,
      "place" in where ? place : null,
      answer.id,
    );
    rememberOpened(href);
    setOpen(false);
    router.push(href);
    return null;
  }

  return (
    <>
      <Button
        look={look}
        icon="template"
        compact={compact}
        label={compact ? "Board aus Vorlage" : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Vorlage
      </Button>
      {isOpen && (
        <TemplatePicker
          workspaceId={workspaceId}
          kind="board"
          places={"places" in where ? where.places : undefined}
          onUse={use}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
