"use client";

import { useActionState, useState, type ReactNode } from "react";
import type { Drop } from "@/app/_ui/drag";
import { Notice } from "@/app/_ui/form";
import { moveDeadlineAction } from "../aufgaben/deadline-actions";
import { moveDeadline } from "../aufgaben/deadline-move";
import { TaskDragArea } from "../aufgaben/project-move";

/** A task of the calendar as far as dragging it needs. */
export type DatedTask = {
  /** The one it is changed in. */
  projectId: string;
  version: number;
  /** The key of the list it stands in: its day, or that of the tasks without a deadline. */
  list: string;
};

/** Around the days: a task dropped on one gets its deadline there. */
export function DeadlineArea({
  workspaceId,
  canMove,
  tasks,
  undated,
  className,
  children,
}: {
  workspaceId: string;
  /** By the rights alone, so that it does not change with the tasks that are shown. */
  canMove: boolean;
  /** Those the account may change, by id. */
  tasks: Record<string, DatedTask>;
  /** The list that takes the deadline away. */
  undated: string;
  className: string;
  children: ReactNode;
}) {
  const [, action] = useActionState(moveDeadlineAction, null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function drop({ item, list }: Drop) {
    const task = tasks[item];
    // A phone lists the tasks of a day outside of it.
    if (!task || task.list === list) return;
    setError(null);
    setBusy(true);
    const { projectId, version } = task;
    const answer = await moveDeadline(
      { workspaceId, projectId, taskId: item },
      version,
      list === undated ? null : list,
    );
    setBusy(false);
    if (answer.status === "refused") setError(answer.message);
  }

  return (
    <>
      {canMove && (
        // Carries the action reference, so that every move can also be posted without script.
        <form action={action} hidden data-deadline-move>
          <input type="hidden" name="workspaceId" value={workspaceId} />
        </form>
      )}
      <p role="status" className="sr-only">
        {busy && "Wird gespeichert."}
      </p>
      {error && (
        <div className="bg-bg rounded-box sticky top-(--top-bar) z-10">
          <Notice tone="error">{error}</Notice>
        </div>
      )}
      <TaskDragArea
        onDrop={canMove ? (dropped) => void drop(dropped) : undefined}
        className={className}
      >
        {children}
      </TaskDragArea>
    </>
  );
}
