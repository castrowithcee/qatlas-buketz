"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { projectPath } from "@/lib/auth/routes";
import {
  deleteTaskAction,
  previewDeletionAction,
} from "../../einstellungen/papierkorb/actions";
import { rememberDeletion } from "../../einstellungen/papierkorb/last-deletion";
import type { ActionTask } from "./task-actions";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";

type Preview = Awaited<ReturnType<typeof previewDeletionAction>>;

/** The confirmation of "Löschen". */
export function DeleteTask({
  workspaceId,
  projectId,
  taskId,
  version,
  title,
  onClose,
  onDeleted,
}: ActionTask & {
  onClose: () => void;
  /** Takes over from here, unless the address is that of the deleted task. */
  onDeleted?: (version: number) => void;
}) {
  const router = useRouter();
  const [preview, setPreview] = useState<Preview>();
  const [refusal, setRefusal] = useState<string>();
  const [busy, startTransition] = useTransition();
  const content = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    previewDeletionAction({ workspaceId, projectId, taskId })
      .catch(() => ({ status: "refused" as const, message: FAILED }))
      .then((answer) => current && setPreview(answer));
    return () => {
      current = false;
    };
  }, [workspaceId, projectId, taskId]);

  function remove() {
    // A dialog around the one of this confirmation: the task lies over a view.
    const overView = content.current
      ?.closest("dialog")
      ?.parentElement?.closest("dialog");
    startTransition(async () => {
      const answer = await deleteTaskAction(
        { workspaceId, projectId, taskId },
        version,
      ).catch(() => ({ status: "refused" as const, message: FAILED }));
      if (answer.status === "refused") return setRefusal(answer.message);
      const isOpen = window.location.pathname.endsWith(`/aufgaben/${taskId}`);
      if (onDeleted && !isOpen) return onDeleted(answer.version);
      rememberDeletion(projectId, {
        taskId,
        version: answer.version,
        stale: true,
      });
      // From the view itself, beside which the task is open.
      const isBeside = document.querySelector("[data-side-panel]") !== null;
      if (onDeleted) onClose();
      if (overView || isBeside) router.back();
      else router.replace(projectPath(workspaceId, projectId));
    });
  }

  const error =
    refusal ?? (preview?.status === "refused" ? preview.message : undefined);
  return (
    <Sheet
      title="Aufgabe löschen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button
            look="danger"
            onClick={remove}
            disabled={busy || preview?.status !== "ok"}
          >
            Löschen
          </Button>
        </>
      }
    >
      <div ref={content} className="flex flex-col gap-2 text-sm">
        <p className="wrap-anywhere">
          „{title}“ verschwindet aus allen ihren Projekten.
        </p>
        {preview === undefined && <p role="status">Wird geprüft …</p>}
        {preview?.status === "ok" && (
          <>
            {preview.subtasks > 0 && (
              <p>
                {preview.subtasks === 1
                  ? "1 Unteraufgabe wird mitgelöscht."
                  : `${preview.subtasks} Unteraufgaben werden mitgelöscht.`}
              </p>
            )}
            <p>
              {preview.until ? `Bis ${preview.until}` : "Ohne Frist"} lässt sie
              sich aus dem Papierkorb wiederherstellen.
            </p>
          </>
        )}
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Sheet>
  );
}
