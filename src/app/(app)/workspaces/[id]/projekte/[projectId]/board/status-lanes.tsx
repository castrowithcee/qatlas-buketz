"use client";

import { useEffect, type ReactNode } from "react";
import { laneId } from "@/app/_ui/lane";
import { focusMoved } from "../aufgaben/arrange";
import { TaskDragArea } from "../aufgaben/project-move";
import { useSetStatus, useStatusChange } from "../aufgaben/status-change";

/** The columns by status: a task dropped on one gets its status. */
export function StatusLanes({
  versions,
  className,
  children,
}: {
  /** Version of every shown task. */
  versions: Record<string, number>;
  className: string;
  children: ReactNode;
}) {
  const { state, action, pending, projectId } = useStatusChange();
  const setStatus = useSetStatus();
  useEffect(() => {
    if (!state) return;
    focusMoved(state.taskId);
    // A column that hides its tasks swallows the card.
    if (document.activeElement === document.body) {
      document
        .getElementById(laneId(state.status))
        ?.focus({ preventScroll: true });
    }
  }, [state]);
  return (
    <>
      {/* Carries the action reference, so that every move can also be posted without script. */}
      <form action={action} hidden data-status-move>
        {projectId && (
          <input type="hidden" name="projectId" value={projectId} />
        )}
      </form>
      <p role="status" className="sr-only">
        {pending ? "Wird gespeichert." : state?.ok ? state.message : ""}
      </p>
      <TaskDragArea
        onDrop={({ item, list }) => setStatus(item, versions[item]!, list)}
        className={className}
      >
        {children}
      </TaskDragArea>
    </>
  );
}
