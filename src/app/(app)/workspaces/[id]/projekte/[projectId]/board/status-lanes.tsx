"use client";

import { useEffect, type ReactNode } from "react";
import { DragArea } from "@/app/_ui/drag";
import { Menu } from "@/app/_ui/menu";
import { focusMoved } from "../aufgaben/arrange";
import { useSetStatus, useStatusChange } from "../aufgaben/status-change";
import type { StatusChoice } from "../aufgaben/status-menu";
import { laneId } from "./lanes";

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
      <DragArea
        onDrop={({ item, list }) => setStatus(item, versions[item]!, list)}
        className={className}
      >
        {children}
      </DragArea>
    </>
  );
}

/** The way to another column without dragging. */
export function StatusMoveMenu({
  taskId,
  version,
  title,
  choices,
}: {
  taskId: string;
  version: number;
  title: string;
  choices: StatusChoice[];
}) {
  const setStatus = useSetStatus();
  return (
    <span data-drag-menu className="contents">
      <Menu
        label={`Verschieben: ${title}`}
        look="quiet"
        icon="move"
        items={choices.map(({ id, name }) => ({ id, label: `Nach „${name}“` }))}
        onSelect={(status) => setStatus(taskId, version, status)}
      />
    </span>
  );
}
