"use client";

import Link from "next/link";
import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { ColorDot } from "@/app/_ui/color";
import { Icon } from "@/app/_ui/icons";
import { Sheet } from "@/app/_ui/sheet";
import type { Color } from "@/lib/catalogs/rules";
import { isTaskId } from "./task-id";

/** The project of the open task, in the head of its sheet. */
export function PaneHead({
  href,
  name,
  color,
}: {
  href: string;
  name: string;
  color: Color | null;
}) {
  return (
    <Link
      href={href}
      className="text-muted hover:text-fg min-h-target flex min-w-0 items-center gap-2 text-sm"
    >
      {color ? (
        <ColorDot color={color} />
      ) : (
        <Icon name="projects" className="size-4" />
      )}
      <span className="line-clamp-2 min-w-0 wrap-anywhere">{name}</span>
    </Link>
  );
}

/**
 * Holds the slot @task of the project layout: a task opened from a view lies over it on a phone and
 * beside it on wide screens. Closing goes back in the history, so the view keeps its place.
 */
export function TaskPane({
  projectHref,
  name,
  color,
  children,
}: {
  projectHref: string;
  /** Of the project. */
  name: string;
  color: Color | null;
  children: ReactNode;
}) {
  const router = useRouter();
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
    <Sheet
      side
      title="Aufgabe"
      head={<PaneHead href={projectHref} name={name} color={color} />}
      footer={null}
      onClose={() => router.back()}
    >
      {children}
    </Sheet>
  );
}
