"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { isOffered, offerUndo } from "@/app/_ui/undo";
import { restoreTaskAction } from "./actions";
import {
  deletionKey,
  dropDeletion,
  rememberDeletion,
  useLastDeletion,
  type Deletion,
} from "./last-deletion";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";

function offerRestore(
  projectId: string,
  { taskId, title, version }: Deletion,
  focus: boolean,
) {
  const key = deletionKey(taskId);
  // It may already tell what came of taking it back.
  if (isOffered(key)) return;
  const named = title ? `„${title}“` : "Aufgabe";
  offerUndo({
    key,
    focus,
    text: `${named} gelöscht.`,
    onClose: () => dropDeletion(projectId, taskId),
    async undo() {
      const form = new FormData();
      form.set("projectId", projectId);
      form.set("taskId", taskId);
      form.set("version", String(version));
      const answer = await restoreTaskAction(null, form).catch(() => null);
      if (!answer) return { ok: false, message: FAILED };
      const isOver =
        answer.status === "restored" || answer.gone.includes(taskId);
      if (isOver) dropDeletion(projectId, taskId);
      return answer.status === "restored"
        ? { ok: true, message: `„${answer.title}“ ist wiederhergestellt.` }
        : { ok: false, message: answer.message, final: isOver };
    },
  });
}

/**
 * Offers "Rückgängig" after a deletion from the task itself. It belongs to the project layout, so
 * that the view behind the task loads anew, and offers it again after a reload.
 */
export function UndoNotice({ projectId }: { projectId: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const deletion = useLastDeletion(projectId);
  // Only once the address has left the deleted task, which would answer with 404.
  const left =
    deletion?.stale && !pathname.endsWith(`/aufgaben/${deletion.taskId}`);

  useEffect(() => {
    if (!deletion || (deletion.stale && !left)) return;
    if (left) {
      router.refresh();
      rememberDeletion(projectId, { ...deletion, stale: false });
    }
    offerRestore(projectId, deletion, !!left);
  }, [left, deletion, projectId, router]);

  return null;
}
