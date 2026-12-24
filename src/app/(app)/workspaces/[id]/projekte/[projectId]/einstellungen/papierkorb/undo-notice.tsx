"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { offerUndo, UndoBar, useUndoOffer } from "@/app/_ui/undo";
import { restoreTaskAction } from "./actions";
import { rememberDeletion, useLastDeletion } from "./last-deletion";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";

/**
 * "Rückgängig" after a deletion. It belongs to the project layout, so that it stays when the task
 * closes and the view behind it loads anew. There is room for one such message, the latest.
 */
export function UndoNotice({ projectId }: { projectId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const deletion = useLastDeletion(projectId);
  const isLatest = useUndoOffer() === null;
  const [answered, setAnswered] = useState<{
    taskId: string;
    text: string;
    error: boolean;
  }>();
  // The answer about an earlier deletion says nothing about a later one.
  const message =
    !deletion || answered?.taskId === deletion.taskId ? answered : undefined;
  const [busy, startTransition] = useTransition();
  const undo = useRef<HTMLButtonElement>(null);
  // Only once the address has left the deleted task, which would answer with 404.
  const left =
    deletion?.stale && !pathname.endsWith(`/aufgaben/${deletion.taskId}`);

  useEffect(() => {
    if (!left || !deletion) return;
    router.refresh();
    offerUndo(null);
    rememberDeletion(projectId, { ...deletion, stale: false });
    undo.current?.focus();
  }, [left, deletion, projectId, router]);

  function restore() {
    const { taskId, version } = deletion!;
    const form = new FormData();
    form.set("projectId", projectId);
    form.set("taskId", taskId);
    form.set("version", String(version));
    startTransition(async () => {
      const answer = await restoreTaskAction(null, form).catch(() => null);
      if (!answer) return setAnswered({ taskId, text: FAILED, error: true });
      if (answer.gone.includes(taskId)) rememberDeletion(projectId, null);
      setAnswered(
        answer.status === "restored"
          ? { taskId, text: "Die Aufgabe ist wiederhergestellt.", error: false }
          : { taskId, text: answer.message, error: true },
      );
    });
  }

  const text = message?.text ?? (deletion && "Aufgabe gelöscht.");
  return (
    <UndoBar
      text={isLatest ? text : null}
      failed={message?.error ?? false}
      onUndo={deletion ? restore : undefined}
      busy={busy}
      undoRef={undo}
      onClose={() => {
        rememberDeletion(projectId, null);
        setAnswered(undefined);
      }}
    />
  );
}
