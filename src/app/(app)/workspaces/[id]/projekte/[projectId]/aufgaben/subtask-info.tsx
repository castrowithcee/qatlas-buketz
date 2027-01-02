import Link from "next/link";
import { Icon } from "@/app/_ui/icons";
import { ShortId } from "@/app/_ui/short-id";
import type { Task } from "@/lib/tasks";

// What view and sheet of a task say about its hierarchy.

export type SubtaskCounts = Pick<
  Task,
  "subtasks" | "hiddenSubtasks" | "openSubtasks"
>;

/** Closed of all tasks directly below, hidden ones included; null without any. */
export function subtaskProgress(task: SubtaskCounts): string | null {
  const total = task.subtasks.length + task.hiddenSubtasks;
  return total === 0 ? null : `${total - task.openSubtasks} von ${total}`;
}

export const hiddenSubtasksText = (hidden: number) =>
  hidden === 1
    ? "1 Unteraufgabe ohne Zugriff"
    : `${hidden} Unteraufgaben ohne Zugriff`;

/** What to say once a task with open parts is done; their status stays. */
export const openPartsNote = (open: number) =>
  open === 1
    ? "1 Unteraufgabe ist noch offen, ihr Status bleibt."
    : `${open} Unteraufgaben sind noch offen, ihr Status bleibt.`;

/** The parent of a task, a hidden one only as a hint. */
export function ParentHint({
  parent,
  hidden,
  href,
  compact = false,
}: {
  parent: Task["parent"];
  hidden: boolean;
  /** Null: the parent has no page for this account. */
  href: string | null;
  /** For a card: small, with a sign instead of the word. */
  compact?: boolean;
}) {
  const size = compact ? "text-[0.8125rem]" : "text-sm";
  if (!parent) {
    return hidden ? <p className={size}>Hauptaufgabe ohne Zugriff</p> : null;
  }
  return (
    <p className={`flex flex-wrap items-center gap-x-1 ${size}`}>
      {compact ? (
        <span data-tip="Hauptaufgabe" className="text-muted flex shrink-0">
          <Icon name="up" className="size-3.5" />
          <span className="sr-only">Hauptaufgabe:</span>
        </span>
      ) : (
        <span className="text-muted">Hauptaufgabe:</span>
      )}
      {href ? (
        <Link
          prefetch={false}
          href={href}
          className="min-h-target inline-flex min-w-0 items-center break-words underline"
        >
          <ShortId id={parent.shortId} />
          {parent.title}
        </Link>
      ) : (
        <span className="min-w-0 break-words">
          <ShortId id={parent.shortId} />
          {parent.title}
        </span>
      )}
    </p>
  );
}
