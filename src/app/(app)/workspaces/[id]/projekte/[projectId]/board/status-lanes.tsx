"use client";

import { useEffect, type ReactNode } from "react";
import { laneId } from "@/app/_ui/lane";
import { focusMoved } from "../aufgaben/arrange";
import { TaskDragArea } from "../aufgaben/project-move";
import { useSetStatus, useStatusChange } from "../aufgaben/status-change";
import { statusFor } from "../aufgaben/task-lists";
import type { ViewSource } from "../aufgaben/view-options";

/** The columns by status: a task dropped on one gets the status that stands for it in the own list of the task. */
export function StatusLanes({
  tasks,
  lanes,
  statuses,
  className,
  children,
}: {
  /** Every shown task by its id. */
  tasks: Record<string, { title: string; version: number; status: string }>;
  /** The ids of the statuses in each column. */
  lanes: Record<string, string[]>;
  statuses: ViewSource["statuses"];
  className: string;
  children: ReactNode;
}) {
  const { state, action, pending, projectId } = useStatusChange();
  const setStatus = useSetStatus();
  function drop(item: string, lane: string) {
    const { title, version, status: before } = tasks[item]!;
    if (lanes[lane]?.includes(before)) return;
    const status = statusFor(statuses, before, lane);
    // One that is not known here is left to the server to refuse.
    const id = status?.id ?? lane;
    if (id === before) return;
    setStatus(item, version, id, {
      text: `„${title}“ hat jetzt den Status „${status?.name ?? ""}“.`,
      title,
      before,
    });
  }
  useEffect(() => {
    if (!state) return;
    focusMoved(state.taskId);
    // A column that hides its tasks swallows the card.
    if (document.activeElement === document.body) {
      const lane = Object.keys(lanes).find((key) =>
        lanes[key]!.includes(state.status),
      );
      document
        .getElementById(laneId(lane ?? state.status))
        ?.focus({ preventScroll: true });
    }
    // Only an answer moves the focus.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
        onDrop={({ item, list }) => drop(item, list)}
        className={className}
      >
        {children}
      </TaskDragArea>
    </>
  );
}
