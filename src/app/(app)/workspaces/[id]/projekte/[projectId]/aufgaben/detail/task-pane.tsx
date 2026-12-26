"use client";

import Link from "next/link";
import { useSelectedLayoutSegments } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { ItemSheet } from "@/app/_ui/item-view";
import { Sign } from "@/app/_ui/symbol";
import type { Color } from "@/lib/catalogs/rules";
import { isTaskId } from "./task-id";
import { useTaskWay } from "./use-task-way";

/** The project of the open task, in its head. */
export function PaneHead({
  href,
  id,
  name,
  color,
}: {
  href: string;
  /** Of the project. */
  id: string;
  name: string;
  color: Color | null;
}) {
  return (
    <Link
      href={href}
      className="text-muted hover:text-fg min-h-target flex min-w-0 items-center gap-2 text-sm"
    >
      <Sign kind="project" id={id} color={color} />
      <span className="line-clamp-2 min-w-0 wrap-anywhere">{name}</span>
    </Link>
  );
}

/**
 * Holds the slot @task of the project layout: a task opened from a view, which stays there. Closing
 * goes back in the history, so the view keeps its place.
 */
export function TaskPane({
  projectHref,
  id,
  name,
  color,
  children,
}: {
  projectHref: string;
  /** Of the project. */
  id: string;
  name: string;
  color: Color | null;
  children: ReactNode;
}) {
  // Next puts a marker for the slot itself in front.
  const [area, taskId] = useSelectedLayoutSegments("task").slice(-2);
  const [behind, behindTask, below] = useSelectedLayoutSegments();
  const inSlot = area === "(.)aufgaben";
  // Another page below aufgaben/, such as the form for a new task, is no task; and neither that form
  // nor the history of a task is a view that a task could lie over.
  const whole =
    inSlot &&
    (!isTaskId(taskId ?? "") ||
      (behind === "aufgaben" && (behindTask === "neu" || below !== undefined)));
  const open = inSlot && !whole;

  useEffect(() => {
    if (whole) window.location.reload();
  }, [whole]);

  const close = useTaskWay(({ pathname }) => {
    const prefix = `${projectHref}/aufgaben/`;
    return pathname.startsWith(prefix) &&
      isTaskId(pathname.slice(prefix.length))
      ? pathname
      : null;
  }, open);

  if (!open) return null;
  return (
    <ItemSheet
      title="Aufgabe"
      head={<PaneHead href={projectHref} id={id} name={name} color={color} />}
      onClose={close}
    >
      {children}
    </ItemSheet>
  );
}
