"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { restoreTaskAction } from "./actions";
import { rememberDeletion, useLastDeletion } from "./last-deletion";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";

/**
 * "Rückgängig" after a deletion. It belongs to the project layout, so that it stays when the task
 * closes and the view behind it loads anew. It waits for the close button, without a time limit.
 */
export function UndoNotice({ projectId }: { projectId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const deletion = useLastDeletion(projectId);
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

  const shown = deletion !== null || message !== undefined;
  return (
    // Always there, so that screen readers announce what appears in it.
    <div
      role="status"
      className="fixed right-2 bottom-[calc(env(safe-area-inset-bottom)+4.5rem)] left-2 z-40 md:bottom-4 md:left-auto md:max-w-sm"
    >
      {shown && (
        <div className="bg-surface text-fg border-control rounded-box flex flex-wrap items-center justify-end gap-2 border p-2 shadow-lg">
          <div className="min-w-0 flex-1 basis-32 text-sm">
            {message ? (
              <Notice tone={message.error ? "error" : "info"}>
                {message.text}
              </Notice>
            ) : (
              "Aufgabe gelöscht."
            )}
          </div>
          {deletion && (
            <Button ref={undo} onClick={restore} disabled={busy}>
              Rückgängig
            </Button>
          )}
          <Button
            look="quiet"
            icon="close"
            label="Hinweis schließen"
            onClick={() => {
              rememberDeletion(projectId, null);
              setAnswered(undefined);
            }}
          />
        </div>
      )}
    </div>
  );
}
