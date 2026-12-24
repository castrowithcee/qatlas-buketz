"use client";

import { useEffect, useState } from "react";
import { ConfirmSheet } from "@/app/_ui/confirm-sheet";
import { Notice } from "@/app/_ui/form";
import { deletionDayAction } from "./actions";

type Answer = Awaited<ReturnType<typeof deletionDayAction>>;

const FAILED =
  "Ob ein persönlicher Bereich besteht und wann er gelöscht würde, ließ sich nicht laden.";

/** Asks before a member goes, and says what becomes of a personal area. */
export function RemoveSheet({
  workspaceId,
  member: { userId, name },
  isSelf,
  onClose,
  onConfirm,
}: {
  workspaceId: string;
  member: { userId: string; name: string };
  isSelf: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  /** Undefined while it is loading. */
  const [answer, setAnswer] = useState<Answer>();
  useEffect(() => {
    let isLeft = false;
    deletionDayAction(workspaceId, userId).then(
      (found) => isLeft || setAnswer(found),
      () => isLeft || setAnswer({ error: FAILED }),
    );
    return () => {
      isLeft = true;
    };
  }, [workspaceId, userId]);

  return (
    <ConfirmSheet
      title="Mitglied entfernen"
      confirm="Entfernen"
      onClose={onClose}
      // Not before the sheet has said what follows.
      onConfirm={() => answer && onConfirm()}
    >
      {name} verliert den Zugriff auf den Workspace mit allen Projekten,
      Teamspaces und Gruppen. Auch die Zuständigkeit für Aufgaben endet.
      <p role="status" className="mt-2 empty:hidden">
        {!answer && "Wird geladen…"}
        {answer && "day" in answer && answer.day !== null && (
          <>
            {isSelf
              ? `Dein persönlicher Bereich bleibt gesperrt erhalten und wird am ${answer.day} gelöscht. Vorher kannst du ihn exportieren und Inhalte ans Team übergeben. Kommst du vorher zurück, ist er wieder da.`
              : `Der persönliche Bereich bleibt gesperrt erhalten und wird am ${answer.day} gelöscht. Kommt ${name} vorher zurück, ist er wieder da.`}
          </>
        )}
      </p>
      {answer && "error" in answer && (
        <div className="mt-2">
          <Notice tone="error">{answer.error}</Notice>
        </div>
      )}
    </ConfirmSheet>
  );
}
