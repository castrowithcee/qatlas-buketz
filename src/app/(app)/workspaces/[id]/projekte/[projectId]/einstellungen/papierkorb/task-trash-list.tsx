"use client";

import { useActionState, useEffect } from "react";
import { taskPath } from "@/lib/auth/routes";
import { olderTrashAction, restoreTaskAction } from "./actions";
import { forgetDeletion } from "./last-deletion";
import type { TrashPage } from "./trash-data";
import { TrashList } from "./trash-list";

export function TaskTrashList({
  workspaceId,
  projectId,
  first,
}: {
  workspaceId: string;
  projectId: string;
  first: TrashPage;
}) {
  const [answer, restore, busy] = useActionState(restoreTaskAction, null);
  useEffect(() => {
    if (answer?.status === "restored") {
      forgetDeletion(projectId, answer.taskId);
    }
  }, [answer, projectId]);
  return (
    <TrashList
      first={first}
      older={(after) => olderTrashAction(projectId, after)}
      answer={answer && { ...answer, id: answer.taskId }}
      restore={restore}
      busy={busy}
      words={{
        list: "Gelöschte Aufgaben",
        none: "Keine gelöschten Aufgaben.",
        older: "Ältere gelöschte Aufgaben laden",
        open: "Aufgabe öffnen",
        above: "einer übergeordneten Aufgabe",
      }}
      hrefOf={(id) => taskPath(workspaceId, projectId, id)}
      fields={(id) => (
        <>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="taskId" value={id} />
        </>
      )}
    />
  );
}
