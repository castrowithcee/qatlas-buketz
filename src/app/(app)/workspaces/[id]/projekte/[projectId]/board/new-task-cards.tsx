"use client";

import Link from "next/link";
import { taskPath } from "@/lib/auth/routes";
import { NewTaskField, useNewTasks } from "../aufgaben/new-task";

const CARD = "border-line bg-bg rounded-box flex border text-sm";

/**
 * The new tasks of a column as cards: those the view does not show by itself, and the names being
 * entered.
 */
export function NewTaskCards({
  group,
  atStart,
}: {
  /** Its key. Null: whatever belongs to no column of the board. */
  group: string | null;
  atStart?: boolean;
}) {
  const { workspaceId, projectId, inGroup } = useNewTasks();
  const { created, entries } = inGroup(group, atStart);
  return (
    <>
      {created.map(({ id, title }) => (
        <li key={id} className={`${CARD} hover:border-control`}>
          <Link
            href={taskPath(workspaceId, projectId, id)}
            className="min-h-target min-w-0 flex-1 px-3 py-2.5 font-[550] break-words"
          >
            {title}
          </Link>
        </li>
      ))}
      {entries.map((entry) => (
        <li key={entry.id} className={`${CARD} p-2`}>
          <NewTaskField entry={entry} />
        </li>
      ))}
    </>
  );
}
