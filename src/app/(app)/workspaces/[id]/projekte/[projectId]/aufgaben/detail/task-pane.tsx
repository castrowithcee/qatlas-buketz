"use client";

import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { Sheet } from "@/app/_ui/sheet";
import { isTaskId } from "./task-id";

/**
 * Holds the slot @task of the project layout: a task opened from a view lies over it on a phone and
 * beside it on wide screens. Closing goes back in the history, so the view keeps its place.
 */
export function TaskPane({
  projectHref,
  children,
}: {
  projectHref: string;
  children: ReactNode;
}) {
  const router = useRouter();
  // Next puts a marker for the slot itself in front.
  const [area, taskId] = useSelectedLayoutSegments("task").slice(-2);
  const [behind, behindTask] = useSelectedLayoutSegments();
  const inSlot = area === "(.)aufgaben";
  // Another page below aufgaben/, such as the form for a new task, is no task; and that form is
  // no view that a task could lie over.
  const whole =
    inSlot &&
    (!isTaskId(taskId ?? "") ||
      (behind === "aufgaben" && behindTask === "neu"));
  const open = inSlot && !whole;

  useEffect(() => {
    if (whole) window.location.reload();
  }, [whole]);

  // Another task takes the place of the open one, so that closing still leads back to the view.
  useEffect(() => {
    if (!open) return;
    function onClick(event: MouseEvent) {
      const { button, metaKey, ctrlKey, shiftKey, altKey } = event;
      if (button !== 0 || metaKey || ctrlKey || shiftKey || altKey) return;
      const link = (event.target as Element).closest<HTMLAnchorElement>(
        "a[href]",
      );
      if (!link || link.target) return;
      const { pathname } = new URL(link.href);
      const prefix = `${projectHref}/aufgaben/`;
      if (!pathname.startsWith(prefix)) return;
      if (!isTaskId(pathname.slice(prefix.length))) return;
      // next/link leaves a prevented click alone.
      event.preventDefault();
      router.replace(pathname, { scroll: false });
    }
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [open, projectHref, router]);

  if (!open) return null;
  return (
    <Sheet side title="Aufgabe" footer={null} onClose={() => router.back()}>
      {children}
    </Sheet>
  );
}
