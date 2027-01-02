"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Notice } from "@/app/_ui/form";
import { laneId } from "@/app/_ui/lane";
import type { StatusCategory } from "@/lib/catalogs/rules";
import { focusMoved } from "../aufgaben/arrange";
import { TaskDragArea } from "../aufgaben/project-move";
import { useSetStatus, useStatusChange } from "../aufgaben/status-change";
import { statusFor, statusForCategory } from "../aufgaben/task-lists";
import { CATEGORY_NAMES, type ViewSource } from "../aufgaben/view-options";

/**
 * The columns by status or category: a task dropped on one gets the status that stands for it in the own list of the
 * task.
 */
export function StatusLanes({
  tasks,
  lanes,
  statuses,
  byCategory,
  className,
  children,
}: {
  /** Every shown task by its id. */
  tasks: Record<string, { title: string; version: number; status: string }>;
  /** The ids of the statuses in each column. */
  lanes: Record<string, string[]>;
  statuses: ViewSource["statuses"];
  /** The key of each column is a category. */
  byCategory: boolean;
  className: string;
  children: ReactNode;
}) {
  const { state, action, pending, projectId } = useStatusChange();
  const setStatus = useSetStatus();
  const [refused, setRefused] = useState<string | null>(null);
  function drop(item: string, lane: string) {
    const { title, version, status: before } = tasks[item]!;
    setRefused(null);
    if (lanes[lane]?.includes(before)) return;
    const category = lane as StatusCategory;
    const status = byCategory
      ? statusForCategory(statuses, before, category)
      : statusFor(statuses, before, lane);
    if (byCategory && !status) {
      setRefused(
        `„${title}“ bleibt, wo die Aufgabe ist: Ihre Statusliste hat keinen aktiven Status der Kategorie „${CATEGORY_NAMES[category]}“.`,
      );
      return;
    }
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
      {refused && (
        <div className="sticky top-(--top-bar) z-10">
          <Notice tone="error">{refused}</Notice>
        </div>
      )}
      <TaskDragArea
        onDrop={({ item, list }) => drop(item, list)}
        className={className}
      >
        {children}
      </TaskDragArea>
    </>
  );
}
